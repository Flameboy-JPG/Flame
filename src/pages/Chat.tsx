import {
  Suspense,
  lazy,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useIsMobile } from "../hooks/useIsMobile";
import {
  Hash,
  Plus,
  Send,
  Reply,
  Smile,
  X,
  ArrowLeft,
  UserPlus,
  UserMinus,
  ImagePlus,
  BarChart3,
  MessageSquare,
  Check,
  Shield,
  Trash2,
  Users,
  Ban,
  EyeOff,
  Clock,
  Lock,
  Megaphone,
  Settings,
  MoreHorizontal,
  ChevronDown,
  ChevronRight,
  FolderPlus,
  Film,
  Music2,
  Play,
  ListPlus,
  LogIn,
  Globe,
  Volume2,
  MicOff,
  Search,
  Flag,
  UserX,
  RotateCcw,
  Sparkles,
  Eye,
  Crown,
  Pencil,
  ChevronUp,
  Copy,
  SmilePlus,
  AtSign,
  CircleUser,
  IdCard,
  Monitor,
  CheckCheck,
  Bell,
  BellOff,
  LockOpen,
  PhoneOff,
  Star,
  Dices,
  CircleHelp,
} from "lucide-react";
import {
  isCherriHostAvailable,
  type Track,
  type MusicCommand,
  type PartyCommand,
  type PartyRoster,
  PARTY_INVITE_KEY,
  MUSIC_RECENT_KEY,
} from "../lib/music";
import Badges, { TrustedMark, type BadgeEntry } from "../components/Badges";
// Admin/moderation surfaces that most sessions never open — lazy so a normal
// /chat visit doesn't pay for their bundle up front.
const RolesManager = lazy(() => import("../components/RolesManager"));
const ChannelSettings = lazy(() => import("../components/ChannelSettings"));
const ModTools = lazy(() => import("../components/ModTools"));
const ModRecord = lazy(() => import("../components/ModRecord"));
import type { ChannelLike } from "../components/ChannelSettings";
import { ActivityInline } from "../components/ActivityBadge";
import VoiceModMenu from "../components/VoiceModMenu";
import ContextMenu, { type MenuEntry } from "../components/ContextMenu";
import { COUNT_BADGE } from "../lib/ui";
import ReactionPill from "../components/ReactionPill";
import ChatBanScreen from "../components/ChatBanScreen";
import ProfileModPanel from "../components/ProfileModPanel";
import MessageSearch from "../components/MessageSearch";
import PublicPlaylistStrip from "../components/PublicPlaylistStrip";
import DecoratedAvatar from "../components/DecoratedAvatar";
import NameTag, { useUsernameStyle } from "../components/NameTag";
import { formatMinutes, parseDurationMinutes } from "../lib/duration";
import { requestNotificationPermission, setActiveChatRoom, unsubscribePush } from "../lib/notifications";
import { blockUser as postBlock } from "../lib/friends";
import { type EquippedMap, invalidateEquipped, setEquipped } from "../lib/equipped";
import { cardBannerStyle, cardSurface, parseCardGradient } from "../lib/cardSurface";
import { PopoverDisplayName, ProfileCardShell } from "../components/ProfileCard";
import { safeArtworkUrl } from "../lib/artwork";
import {
  PUBLIC_ACTIVITY_POLL_MS,
  activeFirst,
  fetchActivities,
  fetchPublicActivities,
  useActivityRevision,
} from "../lib/activity";
import { useVisiblePoll } from "../hooks/useVisiblePoll";
import { pollWhileShown, watchShown } from "../lib/chatShownPoll";
import { fetchRowsAfter } from "../lib/chatGapFill";
import { typersIn } from "../lib/chatTyping";
import {
  appendMessage,
  applyStreamFrame,
  countNewerThan,
  createFrameHold,
  frameKind,
} from "../lib/chatFrames";
import { MODERATOR_PERMISSIONS, PERMISSIONS, can } from "../lib/permissions";
import { parseMessageQuery, toSearchParams, usesStaffFilters } from "../lib/messageQuery";
import { personLabel } from "../lib/reports";
import PollCard from "../components/PollCard";
import { notePollFrame } from "../lib/pollRefresh";
import CasinoCard from "../components/CasinoCard";
import PlayCard from "../components/play/PlayCard";
import { openPlayTab, playFetch, playLinkCode, playShareUrl, type PlayMe } from "../lib/play";
import { REPORT_CATEGORY_LABELS, REPORT_CATEGORY_OPTIONS } from "../lib/reportCategories";
import CasinoHelp from "../components/CasinoHelp";
import { casinoStatsLine } from "../lib/casinoStats";
import PollComposer, { type PollDraft } from "../components/PollComposer";
import { choiceDialog, confirmDialog, promptDialog } from "../lib/dialog";
import { GIF_FAV_MAX, type GifFav, onSettingsChange, patchSettings, readSettings } from "../lib/settings";
import { giphyIdFromUrl, giphyStillUrl } from "../lib/giphy";
import StillImg from "../components/StillImg";
import { dayLabel, startsNewDay } from "../lib/messageDays";
import { deepActiveElement } from "../lib/app-root";
import { isTypingElement, tagIs } from "../lib/domTags";
import { offerAltBans } from "../lib/modPrompts";
import { getMe, getMyPermissions, refreshMeFor } from "../lib/me";
import { clearSessionToken, getSessionToken } from "../lib/session";
import { subscribeNotify } from "../lib/notifyBus";
import {
  dmApi,
  dmErrorText,
  rememberConversation,
  setActiveDm,
  startDms,
  useDmCanMessage,
  useDmRequestCount,
  useDmUnread,
} from "../lib/dms";
import DmSidebar from "../components/dm/DmSidebar";
const DmPane = lazy(() => import("../components/dm/DmPane"));
const PlayHub = lazy(() => import("../components/play/PlayHub"));
const MatchThread = lazy(() => import("../components/play/MatchThread"));

import { openLiveSocket, type LiveSocket } from "../lib/ws";
import { mediaUrl } from "../lib/assetUrl";
import { readJson } from "../lib/storage";
import { sameSet } from "../lib/sameSet";
import { copyText } from "../lib/clipboard";
import { useVoice } from "../lib/voice/use-voice";
import { VoiceConnectedBar } from "../lib/voice/VoiceConnectedBar";
import { motion, AnimatePresence } from "motion/react";
import { NAME } from "../lib/brand";
import {
  loadEmojiCatalog,
  loadEmojiIndex,
  searchEmojiIndex,
  type EmojiEntry,
  type EmojiGroup,
} from "../lib/emojiData";
import {
  CUSTOM_EMOJI,
  CUSTOM_EMOJI_PACKS,
  CUSTOM_EMOJI_RE,
  customEmojiUrl,
  searchCustomEmoji,
} from "../lib/customEmoji";

interface Role {
  id: number;
  name: string;
  color: string | null;
  permissions: number;
  position: number;
}

interface ProfileData {
  id: string;
  username: string;
  display: string;
  pfp: string;
  banner?: string;
  bio?: string;
  pronouns?: string | null;
  badges: BadgeEntry[];
  accountNumber?: number | null;
  profileViews?: number;
  messageCount?: number;
  plusUntil?: string | null;
  cardGradient?: string | null;
  createdAt?: string;
}

const EMOJIS = [
  "😀", "😂", "🥹", "😊", "😍", "😎", "🤔", "😴",
  "😭", "😤", "😡", "🥳", "🤯", "😳", "🙄", "😬",
  "👍", "👎", "👌", "🙏", "👀", "💪", "🔥", "✨",
  "💀", "❤️", "💔", "💯", "🎉", "🚀", "⭐", "⚡",
  "😺", "🍒", "🍕", "☕", "🎮", "🎵", "💬", "✅",
];


const NAMED_EMOJIS: [string, string][] = [
  ["grinning", "😀"], ["smile", "😄"], ["laughing", "😆"], ["joy", "😂"],
  ["rofl", "🤣"], ["sweat_smile", "😅"], ["wink", "😉"], ["blush", "😊"],
  ["slight_smile", "🙂"], ["upside_down", "🙃"], ["heart_eyes", "😍"],
  ["smirk", "😏"], ["yum", "😋"], ["sunglasses", "😎"], ["nerd", "🤓"],
  ["thinking", "🤔"], ["hand_over_mouth", "🤭"], ["shush", "🤫"],
  ["zipper_mouth", "🤐"], ["neutral", "😐"], ["expressionless", "😑"],
  ["rolling_eyes", "🙄"], ["smirk_cat", "😼"], ["pensive", "😔"],
  ["sleepy", "😪"], ["sleeping", "😴"], ["relieved", "😌"], ["drool", "🤤"],
  ["unamused", "😒"], ["sweat", "😓"], ["weary", "😩"], ["tired", "😫"],
  ["pleading", "🥺"], ["cry", "😢"], ["sob", "😭"], ["angry", "😠"],
  ["rage", "😡"], ["triumph", "😤"], ["exploding_head", "🤯"],
  ["flushed", "😳"], ["scream", "😱"], ["fearful", "😨"], ["cold_sweat", "😰"],
  ["disappointed", "😞"], ["grimacing", "😬"], ["lying", "🤥"],
  ["shocked", "😲"], ["hushed", "😯"], ["party", "🥳"], ["partying", "🥳"],
  ["star_struck", "🤩"], ["melting", "🫠"], ["salute", "🫡"], ["skull", "💀"],
  ["ghost", "👻"], ["alien", "👽"], ["robot", "🤖"], ["clown", "🤡"],
  ["poop", "💩"], ["fire", "🔥"], ["sparkles", "✨"], ["star", "⭐"],
  ["zap", "⚡"], ["boom", "💥"], ["100", "💯"], ["tada", "🎉"],
  ["party_popper", "🎉"], ["confetti", "🎊"], ["rocket", "🚀"],
  ["thumbsup", "👍"], ["+1", "👍"], ["thumbsdown", "👎"], ["-1", "👎"],
  ["ok_hand", "👌"], ["pinch", "🤏"], ["v", "✌️"], ["crossed_fingers", "🤞"],
  ["love_you", "🤟"], ["call_me", "🤙"], ["point_up", "☝️"],
  ["raised_hand", "✋"], ["wave", "👋"], ["clap", "👏"], ["pray", "🙏"],
  ["muscle", "💪"], ["eyes", "👀"], ["brain", "🧠"], ["heart", "❤️"],
  ["orange_heart", "🧡"], ["yellow_heart", "💛"], ["green_heart", "💚"],
  ["blue_heart", "💙"], ["purple_heart", "💜"], ["black_heart", "🖤"],
  ["white_heart", "🤍"], ["broken_heart", "💔"], ["sparkling_heart", "💖"],
  ["heartbeat", "💓"], ["check", "✅"], ["x", "❌"], ["warning", "⚠️"],
  ["question", "❓"], ["exclamation", "❗"], ["thinking_balloon", "💭"],
  ["speech", "💬"], ["zzz", "💤"], ["cherry", "🍒"], ["cherries", "🍒"],
  ["pizza", "🍕"], ["burger", "🍔"], ["fries", "🍟"], ["coffee", "☕"],
  ["beer", "🍺"], ["cake", "🍰"], ["birthday", "🎂"], ["gift", "🎁"],
  ["game", "🎮"], ["controller", "🎮"], ["music", "🎵"], ["notes", "🎶"],
  ["headphones", "🎧"], ["cat", "😺"], ["dog", "🐶"], ["money", "💰"],
  ["gem", "💎"], ["crown", "👑"], ["trophy", "🏆"], ["bulb", "💡"],
  ["lock", "🔒"], ["bell", "🔔"], ["hourglass", "⏳"], ["sob_cat", "😿"],
];

function searchEmojis(query: string): [string, string][] {
  const q = query.toLowerCase();
  const starts: [string, string][] = [];
  const contains: [string, string][] = [];
  for (const e of NAMED_EMOJIS) {
    if (e[0] === q) starts.unshift(e);
    else if (e[0].startsWith(q)) starts.push(e);
    else if (e[0].includes(q)) contains.push(e);
  }
  return [...starts, ...contains].slice(0, 8);
}





function emojiCodepoints(emoji: string): string {
  const hasZWJ = [...emoji].some((c) => c.codePointAt(0) === 0x200d);
  const cps: string[] = [];
  for (const ch of emoji) {
    const cp = ch.codePointAt(0);
    if (cp == null) continue;
    const hex = cp.toString(16);
    if (!hasZWJ && hex === "fe0f") continue;
    cps.push(hex);
  }
  return cps.join("-");
}
function twemojiUrl(emoji: string): string {
  return `https://cdn.jsdelivr.net/gh/jdecked/twemoji@17.0.3/assets/svg/${emojiCodepoints(emoji)}.svg`;
}

/**
 * Image source for anything the UI treats as a single emoji — a unicode char
 * or one of our `:d_name:` pack shortcodes. Every place that showed a twemoji
 * (reactions, pickers) goes through this so pack emoji work there too.
 */
function emojiSrc(token: string): string {
  return customEmojiUrl(token) ?? twemojiUrl(token);
}

const EMOJI_RE =
  /\p{RI}\p{RI}|\p{Extended_Pictographic}(\uFE0F|\p{Emoji_Modifier})?(\u200D\p{Extended_Pictographic}(\uFE0F|\p{Emoji_Modifier})?)*/gu;

function withTwemoji(text: string, keyPrefix = "e"): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  let last = 0;
  let k = 0;
  for (const m of text.matchAll(EMOJI_RE)) {
    const idx = m.index ?? 0;
    if (idx > last) out.push(text.slice(last, idx));
    const e = m[0];
    out.push(
      <img
        key={`${keyPrefix}${k++}`}
        src={twemojiUrl(e)}
        alt={e}
        draggable={false}
        loading="lazy"
        decoding="async"
        className="mx-px inline-block h-[1.25em] w-[1.25em] align-[-0.2em]"
      />,
    );
    last = idx + e.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/**
 * Pack emoji (`:d_cry:`) first, unicode for everything around them. Unknown
 * shortcodes fall through untouched, so typing `:not_an_emoji:` still reads as
 * the text you wrote.
 */
function withEmoji(text: string, keyPrefix = "e"): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  let last = 0;
  let k = 0;
  CUSTOM_EMOJI_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = CUSTOM_EMOJI_RE.exec(text)) !== null) {
    const url = customEmojiUrl(m[1]);
    if (!url) continue;
    if (m.index > last)
      out.push(...withTwemoji(text.slice(last, m.index), `${keyPrefix}t${k}-`));
    out.push(
      <StillImg
        key={`${keyPrefix}c${k++}`}
        src={url}
        alt={m[0]}
        title={m[0]}
        draggable={false}
        loading="lazy"
        decoding="async"
        className="mx-px inline-block h-[1.5em] w-[1.5em] align-[-0.35em] object-contain"
      />,
    );
    last = m.index + m[0].length;
  }
  if (last < text.length)
    out.push(...withTwemoji(text.slice(last), `${keyPrefix}t${k}-`));
  return out;
}

// URLs — http(s):// or www.-prefixed. Trailing punctuation is stripped so
// "look at https://foo.bar." doesn't grab the period.
const URL_RE = /\b(?:https?:\/\/|www\.|(?:cherri|fern):\/\/play\?)[^\s<]+/gi;
function normalizeUrl(raw: string): { href: string; display: string } {
  let display = raw;
  while (display.length && /[.,;:!?)\]}'"]/.test(display[display.length - 1])) {
    display = display.slice(0, -1);
  }
  const href = /^https?:\/\//i.test(display) ? display : `https://${display}`;
  return { href, display };
}
function isExternal(href: string): boolean {
  try {
    return new URL(href).hostname !== window.location.hostname;
  } catch {
    return true;
  }
}
async function openExternal(href: string) {
  if (!isExternal(href)) {
    window.open(href, "_blank", "noopener,noreferrer");
    return;
  }
  let host = href;
  try {
    host = new URL(href).hostname;
  } catch { /* ignore */ }
  const ok = await confirmDialog({
    title: `You're leaving ${NAME}`,
    message: `This link goes to ${host}. ${NAME} can't vouch for what's on the other side, do you want to continue?`,
    confirmText: "Open link",
    cancelText: "Stay here",
  });
  if (ok) window.open(href, "_blank", "noopener,noreferrer");
}

function withLinks(text: string, keyPrefix = "u"): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  let last = 0;
  let k = 0;
  URL_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = URL_RE.exec(text)) !== null) {
    const idx = m.index;
    const raw = m[0];
    if (idx > last)
      out.push(...withEmoji(text.slice(last, idx), `${keyPrefix}t${k}-`));
    const { href, display } = normalizeUrl(raw);
    const trailing = raw.slice(display.length);
    const room = playLinkCode(display);
    out.push(
      room ? (
        <a
          key={`${keyPrefix}l${k}`}
          href={playShareUrl(room)}
          onClick={(e) => {
            e.preventDefault();
            openPlayTab(room);
          }}
          className="inline-flex items-center gap-1 rounded-md bg-(--accent)/15 px-1.5 py-0.5 text-xs font-semibold text-(--accent) transition-colors hover:bg-(--accent)/25"
        >
          <Dices size={14} />
          Join game {room}
        </a>
      ) : (
      <a
        key={`${keyPrefix}l${k}`}
        href={href}
        onClick={(e) => {
          e.preventDefault();
          void openExternal(href);
        }}
        className="text-(--accent) underline decoration-(--accent)/40 underline-offset-2 hover:decoration-(--accent) break-all"
      >
        {display}
      </a>
      ),
    );
    if (trailing) out.push(trailing);
    last = idx + raw.length;
    k++;
  }
  if (last < text.length)
    out.push(...withEmoji(text.slice(last), `${keyPrefix}t${k}-`));
  return out;
}

/**
 * `||spoiler||` — covered until clicked, and it stays revealed afterwards.
 * The text is really in the DOM, so this hides it from a shoulder-surfer, not
 * from anyone determined; `select-none` at least keeps a drag-select of the
 * surrounding message from scooping up the hidden words.
 */
function Spoiler({ children }: { children: React.ReactNode }) {
  const [shown, setShown] = useState(false);
  if (shown)
    return (
      <span className="rounded bg-(--bg-3)/60 px-0.5">{children}</span>
    );
  return (
    <span
      role="button"
      tabIndex={0}
      aria-label="Reveal spoiler"
      onClick={(e) => {
        e.stopPropagation();
        setShown(true);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          setShown(true);
        }
      }}
      className="cursor-pointer select-none rounded bg-(--bg-4) px-0.5 text-transparent transition-colors hover:bg-(--bg-3)"
    >
      {children}
    </span>
  );
}

/**
 * One-line preview of a message (search hits). Spoilers are
 * masked: those previews render raw text, so without this a `||spoiler||`
 * would sit unhidden in the sidebar while the message itself stays covered.
 */
function previewText(text: string): string {
  return text.replace(/\|\|[^\n]+?\|\|/g, "▬▬▬▬");
}

const MD_RE =
  /(`[^`\n]+`)|(\|\|[^\n]+?\|\|)|(\*\*[^\n]+?\*\*)|(~~[^\n]+?~~)|(\*[^\s*][^\n]*?\*)|((?<![A-Za-z0-9])_[^\s_][^\n]*?_(?![A-Za-z0-9]))/;
function withInlineMarkdown(text: string, keyPrefix = "md"): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  let rest = text;
  let k = 0;
  while (rest.length) {
    const m = MD_RE.exec(rest);
    if (!m) {
      out.push(...withLinks(rest, `${keyPrefix}${k++}-`));
      break;
    }
    if (m.index > 0)
      out.push(...withLinks(rest.slice(0, m.index), `${keyPrefix}${k++}-`));
    const tok = m[0];
    if (tok.startsWith("`")) {
      out.push(
        <code
          key={`${keyPrefix}c${k++}`}
          className="rounded border border-(--border-4) bg-(--bg-3) px-1 py-0.5 font-mono text-[0.85em] text-(--bright-text)"
        >
          {tok.slice(1, -1)}
        </code>,
      );
    } else if (tok.startsWith("||")) {
      out.push(
        <Spoiler key={`${keyPrefix}sp${k++}`}>
          {withInlineMarkdown(tok.slice(2, -2), `${keyPrefix}sp${k}-`)}
        </Spoiler>,
      );
    } else if (tok.startsWith("**")) {
      out.push(
        <strong key={`${keyPrefix}b${k++}`} className="font-semibold">
          {withInlineMarkdown(tok.slice(2, -2), `${keyPrefix}b${k}-`)}
        </strong>,
      );
    } else if (tok.startsWith("~~")) {
      out.push(
        <s key={`${keyPrefix}s${k++}`}>
          {withInlineMarkdown(tok.slice(2, -2), `${keyPrefix}s${k}-`)}
        </s>,
      );
    } else {
      out.push(
        <em key={`${keyPrefix}i${k++}`} className="italic">
          {withInlineMarkdown(tok.slice(1, -1), `${keyPrefix}i${k}-`)}
        </em>,
      );
    }
    rest = rest.slice(m.index + tok.length);
  }
  return out;
}

// Mirrors server/lib/mentions.ts — the everyone/here branch needs the trailing
// lookahead or it matches inside longer words ("@everyonelse", "@heretic").
// Usernames fall through to the second group, hence `m[1] ?? m[2]` below.
const MENTION_RE = /@(?:(everyone|here|staff)(?![A-Za-z0-9_])|([A-Za-z0-9_]+))/g;
/**
 * Render one line: emoji + inline markdown + verified @mentions. Only real
 * usernames (in `usernames`) become mention chips, and @everyone/@here only
 * when `allowEveryone` says the server authorised this specific message
 * (`allowStaff` likewise for @staff). Never infer that from the text: anyone
 * can type @everyone, and treating the text as proof is what let any user
 * fake a ping. Unknown @tokens stay plain.
 */
function renderInline(
  text: string,
  usernames: Set<string>,
  onUser: (u: string) => void,
  keyPrefix = "",
  allowEveryone = false,
  allowStaff = false,
): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  let last = 0;
  let k = 0;
  let m: RegExpExecArray | null;
  MENTION_RE.lastIndex = 0;
  while ((m = MENTION_RE.exec(text)) !== null) {
    const idx = m.index;
    if (idx > last)
      out.push(...withInlineMarkdown(text.slice(last, idx), `${keyPrefix}t${k}-`));
    const token = m[1] ?? m[2];
    const isEveryone = m[1] !== undefined;
    const authorised = token === "staff" ? allowStaff : allowEveryone;
    if (isEveryone && authorised) {
      out.push(
        <span
          key={`${keyPrefix}e${k}`}
          className="rounded bg-(--accent)/15 px-1 font-medium text-(--accent)"
        >
          @{token}
        </span>,
      );
    } else if (!isEveryone && usernames.has(token)) {
      out.push(
        <button
          key={`${keyPrefix}m${k}`}
          onClick={() => onUser(token)}
          className="rounded bg-(--accent)/15 px-1 font-medium text-(--accent) hover:underline"
        >
          @{token}
        </button>,
      );
    } else {
      out.push(<span key={`${keyPrefix}p${k}`}>@{token}</span>);
    }
    last = idx + m[0].length;
    k++;
  }
  if (last < text.length)
    out.push(...withInlineMarkdown(text.slice(last), `${keyPrefix}t${k}-`));
  return out;
}

// Block-level: leading #, ##, ### at the start of a line become headings.
const HEADING_RE = /^(#{1,3})\s+(.*)$/;
const HEADING_CLASS: Record<number, string> = {
  1: "block text-lg font-bold mt-1.5 mb-0.5",
  2: "block text-base font-bold mt-1.5 mb-0.5",
  3: "block text-sm font-semibold mt-1 mb-0.5",
};
/**
 * A ```fenced``` block: monospace, scrolls sideways rather than wrapping (so
 * indentation survives), with the language label and a copy button. Nothing
 * inside is parsed — code is shown exactly as it was typed, which is the whole
 * point of fencing it.
 */
function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    // A blocked clipboard changes nothing: the text is selectable anyway.
    if (await copyText(code)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }
  };
  return (
    <span className="my-1 block overflow-hidden rounded-lg border border-(--border-4) bg-(--bg-2)">
      <span className="flex items-center justify-between gap-2 border-b border-(--border-4) bg-(--bg-3) px-2 py-1">
        <span className="font-mono text-[10px] uppercase tracking-wide text-(--text-muted)">
          {lang || "code"}
        </span>
        <button
          type="button"
          onClick={copy}
          className="flex items-center gap-1 rounded px-1 py-0.5 text-[10px] text-(--text-muted) hover:bg-(--bg-4) hover:text-(--bright-text)"
        >
          {copied ? <Check size={11} /> : <Copy size={11} />}
          {copied ? "Copied" : "Copy"}
        </button>
      </span>
      <span className="block overflow-x-auto px-2.5 py-2">
        <code className="block whitespace-pre font-mono text-[0.85em] leading-relaxed text-(--bright-text)">
          {code}
        </code>
      </span>
    </span>
  );
}

/** Render the non-fenced part of a message, line by line, so headings work. */
function renderLines(
  text: string,
  usernames: Set<string>,
  onUser: (u: string) => void,
  allowEveryone: boolean,
  keyPrefix: string,
  allowStaff = false,
): React.ReactNode[] {
  return text.split("\n").map((line, i) => {
    const h = HEADING_RE.exec(line);
    const inner = renderInline(
      h ? h[2] : line,
      usernames,
      onUser,
      `${keyPrefix}L${i}-`,
      allowEveryone,
      allowStaff,
    );
    if (h) {
      return (
        <span key={`${keyPrefix}h${i}`} className={HEADING_CLASS[h[1].length]}>
          {inner}
        </span>
      );
    }
    // Blank lines keep their height via a zero-width space.
    return (
      <span key={`${keyPrefix}r${i}`} className="block">
        {line.length ? inner : "​"}
      </span>
    );
  });
}

// ```lang\n…\n``` — the language tag is optional, and only counts as one when
// a newline follows it, so a one-liner like ```rm -rf``` is code rather than a
// block labelled "rm". An unclosed fence doesn't match at all: a message that
// merely contains ``` stays plain text instead of swallowing the rest of it.
const FENCE_RE =
  /```(?:([A-Za-z0-9+#._-]*)[ \t]*\r?\n)?([\s\S]*?)```/g;

/**
 * Render full message text: fenced code blocks come out verbatim, and
 * everything around them still gets headings, inline markdown, emoji, and
 * @mentions.
 */
function renderContent(
  text: string,
  usernames: Set<string>,
  onUser: (u: string) => void,
  allowEveryone = false,
  allowStaff = false,
): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  let last = 0;
  let k = 0;
  let m: RegExpExecArray | null;
  FENCE_RE.lastIndex = 0;
  while ((m = FENCE_RE.exec(text)) !== null) {
    // The newline that ends the line before a fence is the fence's own
    // separator; keeping it would leave a blank line above every block. Two
    // adjacent fences leave nothing between them, hence the empty check.
    const before = text.slice(last, m.index).replace(/\r?\n$/, "");
    if (before)
      out.push(
        ...renderLines(before, usernames, onUser, allowEveryone, `s${k}-`, allowStaff),
      );
    out.push(
      <CodeBlock
        key={`f${k}`}
        lang={(m[1] ?? "").toLowerCase()}
        code={m[2].replace(/\r?\n$/, "")}
      />,
    );
    last = m.index + m[0].length;
    k++;
  }
  const tail = last ? text.slice(last).replace(/^\r?\n/, "") : text;
  if (tail || !out.length)
    out.push(...renderLines(tail, usernames, onUser, allowEveryone, `s${k}-`, allowStaff));
  return out;
}

// Short two-tone notification blip via WebAudio (no asset needed).
let audioCtx: AudioContext | null = null;
let pingSuspendTimer: ReturnType<typeof setTimeout> | null = null;
function playPing() {
  try {
    audioCtx =
      audioCtx ??
      new (window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext)();
    const ctx = audioCtx;
    if (pingSuspendTimer) clearTimeout(pingSuspendTimer);
    // Scheduled once the context is running: currentTime is frozen while it
    // is suspended, and a device that takes longer than the 0.2s envelope to
    // wake would play the whole blip "in the past", i.e. silently.
    const blip = () => {
      const now = ctx.currentTime;
      const notes = [880, 1175];
      notes.forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.value = freq;
        const t = now + i * 0.1;
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.exponentialRampToValueAtTime(0.18, t + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
        osc.connect(gain).connect(ctx.destination);
        osc.start(t);
        osc.stop(t + 0.2);
      });
      // A running context keeps the audio thread and the output device busy
      // until the tab closes, which on a weak machine is a constant cost for a
      // blip heard a few times an hour. The blip is 0.3s; the rest is slack.
      if (pingSuspendTimer) clearTimeout(pingSuspendTimer);
      pingSuspendTimer = setTimeout(() => {
        pingSuspendTimer = null;
        ctx.suspend().catch(() => {});
      }, 1500);
    };
    // Browsers suspend the context until a user gesture — resume so it's audible.
    if (ctx.state === "suspended") ctx.resume().then(blip, () => {});
    else blip();
  } catch {
    /* audio unavailable — ignore */
  }
}

/** How close to the bottom still counts as "pinned". Generous enough that a
 * stray trackpad nudge doesn't stop autoscroll, small enough that genuinely
 * reading scrollback does. */
const NEAR_BOTTOM_PX = 120;

interface ChatChannel {
  name: string;
  private: boolean;
  kind?: "text" | "voice" | "casino";
  postRoleIds?: number[];
  viewRoleIds?: number[];
  categoryId?: number | null;
  position?: number;
  allowMedia?: boolean;
  allowAnyLink?: boolean;
  wordFilter?: boolean;
  /** Readable by anyone who can see it, writable only by trusted members. */
  trustedOnly?: boolean;
  slowmode?: number;
  /** Managers-and-up posting. Everyone can still read a locked channel. */
  locked?: boolean;
  canPost?: boolean;
}

interface Category {
  id: number;
  name: string;
  position: number;
}

interface ConvMember {
  id: string;
  username: string;
  display: string;
  pfp: string;
}

interface Friend {
  id: number;
  user: ConvMember;
  status: string;
}

interface BlockedUser {
  id: number;
  user: ConvMember;
  createdAt: string;
}

interface Member {
  id: string;
  username: string;
  display: string;
  pfp: string;
  // Array, not the raw column: /api/members adds the synthetic PLUS badge for
  // day-pass and Stripe members, whose entitlement isn't stored in users.badges.
  badges: BadgeEntry[];
  online: boolean;
}

interface UserMeta {
  badges: BadgeEntry[];
  avatarUrl: string;
  display?: string;
  username?: string;
  v: number;
}
type UserMetaMap = Record<string, UserMeta>;

interface MentionItem {
  username: string;
  label: string;
  pfp?: string;
}

type Target = { type: "channel"; key: string };

interface ReactionGroup {
  emoji: string;
  userIds: string[];
}

interface ChatMessage {
  id: number;
  fromUserId: string;
  username: string;
  avatarUrl: string;
  content: string;
  badges: string;
  sentAt: string;
  editedAt?: string | null;
  room: string | null;
  replyToId: number | null;
  reactions?: ReactionGroup[];
  imageUrl?: string | null;
  /** Server-stamped at send time: the sender held MENTION_EVERYONE *and* the
   * text contains @everyone/@here. Never trust the text alone — that's what
   * let any user fake a ping. Absent on messages sent before the column. */
  mentionsEveryone?: boolean;
  /** Same contract for @staff: the sender held PING_STAFF. */
  mentionsStaff?: boolean;
  /** A message the word filter refused. Never stored: staff receive it over
   * the notify socket and it lives in this tab only. */
  filtered?: { word: string; action: "block" | "censor" | "flag" };
  /** A /check of a link the channel won't take. Never stored: it lives in
   * the sender's tab only. */
  privateCheck?: LinkCheckCardData;
  trackShareJson?: string | null;
  sharedPlaylistId?: string | null;
  partyInviteJson?: string | null;
  linkCheckJson?: string | null;
  /** Set when this message *is* a poll. The poll's state lives behind
   * /api/polls/:id rather than in the row, because votes keep changing and
   * each viewer sees a different version of it. */
  pollId?: string | null;
  /** Public view of a casino game card, rewritten in place by `casino`
   * stream frames as the game moves. */
  casinoJson?: string | null;
  playJson?: string | null;
}

interface PartyInvite {
  partyId: string;
  hostName: string;
  track?: { title: string; artist: string; artwork: string } | null;
}

interface SharePlaylist {
  id: string;
  name: string;
  tracks: Track[];
}

const QUICK_REACTIONS = ["👍", "❤️", "😂", "🔥", "🎉", "👀", "😭", "🙏"];

interface GifItem {
  id: string;
  url: string;
  preview: string;
  width: number;
  height: number;
  title: string;
}

// `/check filters` is plain text, and messages cap at 2000 chars server-side,
// so the catalogue is split rather than silently truncated.
const CHECK_CHUNK = 1900;

interface CheckFilter {
  key: string;
  name: string;
  emoji: string;
}

/** `/check filters` — the names the filter argument accepts, two per line. */
function formatFilterList(filters: CheckFilter[]): string[] {
  const lines: string[] = [];
  for (let i = 0; i < filters.length; i += 2) {
    lines.push(
      filters
        .slice(i, i + 2)
        .map((f) => `${f.emoji} \`${f.key}\` ${f.name}`)
        .join("  ·  "),
    );
  }
  const chunks: string[] = [];
  let cur = `### 🧰 ${filters.length} filters\nUse one with \`/check <filter> <url>\``;
  for (const line of lines) {
    if (cur.length + 1 + line.length > CHECK_CHUNK) {
      chunks.push(cur);
      cur = line;
    } else {
      cur += `\n${line}`;
    }
  }
  chunks.push(cur);
  return chunks;
}

/** The card payload stored on the message and rendered by LinkCheckCard. */
interface LinkCheckRow {
  filter: string;
  name: string;
  emoji: string;
  category: string;
  blocked: boolean | null;
}
interface LinkCheckCardData {
  url: string;
  status: "loading" | "done" | "error";
  filter?: string;
  error?: string;
  results: LinkCheckRow[];
}

function parseLinkCheck(json: string): LinkCheckCardData | null {
  try {
    const card = JSON.parse(json) as LinkCheckCardData;
    return Array.isArray(card?.results) && card.url ? card : null;
  } catch {
    return null;
  }
}

interface SlashCmd {
  name: string;
  args: string;
  desc: string;
  mod?: boolean;
  owner?: boolean;
  // Any-of permission mask. Narrower than `mod`, which every staff tier
  // passes: a trial mod should not be offered commands the server refuses.
  perm?: number;
  /** Only offered, and only accepted, in a casino channel. */
  casino?: boolean;
}
const SLASH_COMMANDS: SlashCmd[] = [
  { name: "shrug", args: "[text]", desc: "¯\\_(ツ)_/¯" },
  { name: "tableflip", args: "[text]", desc: "(╯°□°)╯︵ ┻━┻" },
  { name: "unflip", args: "[text]", desc: "┬─┬ ノ( ゜-゜ノ)" },
  { name: "lenny", args: "[text]", desc: "( ͡° ͜ʖ ͡°)" },
  { name: "flip", args: "", desc: "Flip a coin" },
  { name: "roll", args: "[max]", desc: "Roll a die" },
  { name: "8ball", args: "<question>", desc: "Ask the magic 8-ball" },
  { name: "giphy", args: "<query>", desc: "Open the GIF picker" },
  {
    name: "check",
    args: "[filter] <url>",
    desc: "Check a link against web filters — /check filters to list them",
  },
  { name: "spoiler", args: "<text>", desc: "Wrap text in spoilers" },
  { name: "timeout", args: "<@user> <length> <reason>", desc: "Timeout a member", mod: true },
  { name: "untimeout", args: "<@user>", desc: "Lift a timeout", perm: PERMISSIONS.MUTE_MEMBERS },
  { name: "ban", args: "<@user> [length] <reason>", desc: "Ban from chat (no length = permanent)", mod: true },
  { name: "unban", args: "<@user>", desc: "Lift a chat ban", mod: true },
  { name: "warn", args: "<@user> <reason>", desc: "Warn a member", perm: PERMISSIONS.WARN_MEMBERS },
  { name: "slowmode", args: "<seconds>", desc: "Set channel slowmode (decimals ok, e.g. 0.5)", perm: PERMISSIONS.MANAGE_CHANNELS | PERMISSIONS.SET_SLOWMODE },
  { name: "lock", args: "", desc: "Lock the channel — only managers can post", perm: PERMISSIONS.LOCKDOWN },
  { name: "unlock", args: "", desc: "Unlock the channel", perm: PERMISSIONS.LOCKDOWN },
  { name: "purge", args: "<count>", desc: "Delete recent messages", perm: PERMISSIONS.PURGE_MESSAGES },
  { name: "lockall", args: "", desc: "Lock every channel — only managers can post", perm: PERMISSIONS.LOCKDOWN },
  { name: "unlockall", args: "", desc: "Lift the chat lockdown", perm: PERMISSIONS.LOCKDOWN },
  { name: "lockvc", args: "", desc: "Lock every voice channel — only managers can be in a call", perm: PERMISSIONS.LOCKDOWN },
  { name: "unlockvc", args: "", desc: "Open the voice channels again", perm: PERMISSIONS.LOCKDOWN },
  { name: "pausesignups", args: "[minutes]", desc: "Pause new account creation (default 60, max 1440)", perm: PERMISSIONS.LOCKDOWN },
  { name: "resumesignups", args: "", desc: "Let new accounts sign up again", perm: PERMISSIONS.LOCKDOWN },
  { name: "startlog", args: "", desc: "Send staff audit logs to this channel", owner: true },
  { name: "stoplog", args: "", desc: "Stop staff audit logging", owner: true },
  { name: "startchatlog", args: "", desc: "Copy server chat activity to this channel", owner: true },
  { name: "stopchatlog", args: "", desc: "Stop server chat logging", owner: true },
  { name: "casino", args: "", desc: "List every casino command", casino: true },
  { name: "bal", args: "", desc: "Show your coin balance", casino: true },
  { name: "bj", args: "<bet>", desc: "Blackjack: hit, stand or double", casino: true },
  { name: "mines", args: "<bet> [mines=3]", desc: "Mines: 5×5 grid, cash out before a bomb", casino: true },
  { name: "crash", args: "<bet> [auto]", desc: "Crash: join the round, cash out before it busts", casino: true },
  { name: "dice", args: "<bet> <over|under> <n>", desc: "Dice: roll over or under a number", casino: true },
  { name: "limbo", args: "<bet> <target>", desc: "Limbo: beat a target multiplier (1.01–1000)", casino: true },
  { name: "plinko", args: "<bet> [low|med|high]", desc: "Plinko: drop a ball", casino: true },
  { name: "roulette", args: "<bet> <pick>", desc: "Roulette: 0–36, red, black, odd, even, low, high, 1-12, col1…", casino: true },
  { name: "c4", args: "[@user] <stake>", desc: "Connect 4 for coins (no user = open challenge)", casino: true },
  { name: "ttt", args: "[@user] <stake>", desc: "Tic-tac-toe for coins (no user = open challenge)", casino: true },
  { name: "rps", args: "[@user] <stake>", desc: "Rock paper scissors, best of 3 (no user = open challenge)", casino: true },
  { name: "duel", args: "[@user] <stake>", desc: "Coinflip duel (no user = open challenge)", casino: true },
  { name: "ms", args: "[@user] <stake>", desc: "Minesweeper race on the same board (no user = open challenge)", casino: true },
  { name: "minesweeper", args: "[@user] <stake>", desc: "Same as /ms", casino: true },
  { name: "hilo", args: "<bet>", desc: "Hi-lo: call the next card higher or lower, cash out any time", casino: true },
  { name: "keno", args: "<bet> [numbers]", desc: "Keno: pick up to 10 of 40, 10 are drawn (none = 5 quick picks)", casino: true },
  { name: "stats", args: "[@user]", desc: "Casino stats: games, wins, net coins, biggest win", casino: true },
];

type ChatNetwork = "cherri" | "vortex";
const NETWORK_OPTIONS: {
  id: ChatNetwork;
  label: string;
  desc: string;
  disabled?: boolean;
}[] = [
  { id: "cherri", label: NAME, desc: "This server, just us" },
  { id: "vortex", label: "Vortex", desc: "Vortex network", disabled: true },
];

function NetworkPicker({
  network,
  onChange,
  open,
  onToggle,
  floating,
}: {
  network: ChatNetwork;
  onChange: (n: ChatNetwork) => void;
  open: boolean;
  onToggle: () => void;
  floating?: boolean;
}) {
  // A dropdown whose only other entry is disabled is not a choice.
  if (NETWORK_OPTIONS.filter((n) => !n.disabled).length < 2) return null;
  return (
    <div className={floating ? "relative" : "relative shrink-0 border-b border-(--border-4) p-2"}>
      <button
        onClick={onToggle}
        className={
          floating
            ? "flex items-center gap-1.5 rounded-chip border border-(--border-4) bg-(--bg-1) px-3 py-1.5 text-xs font-medium text-(--text) shadow-lg hover:bg-(--bg-2)"
            : "flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-medium text-(--text) hover:bg-(--bg-2)"
        }
      >
        <Globe size={14} className="shrink-0 text-(--text-muted)" />
        <span className={floating ? "max-w-40 truncate text-left" : "flex-1 truncate text-left"}>
          {NETWORK_OPTIONS.find((n) => n.id === network)?.label}
        </span>
        <ChevronDown
          size={14}
          className={`shrink-0 text-(--text-muted) transition-transform ${
            open ? "rotate-180" : ""
          }`}
        />
      </button>
      <AnimatePresence>
        {open && (
          <motion.div
            className={
              floating
                ? "absolute right-0 top-full z-20 mt-1 w-64 rounded-xl border border-(--border-4) bg-(--bg-1) p-1 shadow-xl"
                : "absolute left-2 right-2 top-full z-20 mt-1 rounded-xl border border-(--border-4) bg-(--bg-1) p-1 shadow-xl"
            }
            initial={{ opacity: 0, scale: 0.95, y: 4 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 4 }}
            transition={{ duration: 0.12 }}
          >
            {NETWORK_OPTIONS.map((n) => (
              <button
                key={n.id}
                disabled={n.disabled}
                onClick={() => onChange(n.id)}
                title={n.disabled ? "Coming soon" : undefined}
                className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs ${
                  n.disabled
                    ? "cursor-not-allowed opacity-40"
                    : "text-(--text) hover:bg-(--bg-2) hover:text-(--bright-text)"
                }`}
              >
                <span className="flex-1">
                  <span className="block truncate font-medium">{n.label}</span>
                  <span className="block truncate text-[10px] text-(--text-muted)">
                    {n.disabled ? "Coming soon" : n.desc}
                  </span>
                </span>
                {network === n.id && (
                  <Check size={14} className="shrink-0 text-(--accent)" />
                )}
              </button>
            ))}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

interface Me {
  id: string;
  username: string;
  display: string;
  pfp: string;
}

// Endpoints are inconsistent about badge shape: /api/members and
// /api/users/list return a parsed array (they synthesise the PLUS chip
// server-side), while message rows carry the raw JSON column. Accept both —
// passing an array to the string path used to throw twice over, once in
// JSON.parse and again on the .split fallback.
function parseBadges(raw: string | BadgeEntry[] | null | undefined): BadgeEntry[] {
  if (Array.isArray(raw)) return raw;
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? (v as BadgeEntry[]) : [];
  } catch {
    return raw.split(",").map((s) => s.trim()).filter(Boolean);
  }
}

// toLocaleTimeString builds a new Intl.DateTimeFormat on every call (~25us), and
// every message row calls this each time it renders.
const TIME_FMT = new Intl.DateTimeFormat([], { hour: "2-digit", minute: "2-digit" });
function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return TIME_FMT.format(d);
}

/** Same author and within 5 minutes → group under the previous message. */
function isGrouped(prev: ChatMessage | undefined, msg: ChatMessage): boolean {
  if (!prev) return false;
  if (prev.fromUserId !== msg.fromUserId) return false;
  return Date.parse(msg.sentAt) - Date.parse(prev.sentAt) < 5 * 60_000;
}

// The helpers below exist so a state write that changes nothing can hand React
// back the value it already has. A new Set/array with the same contents is a
// state change as far as React can tell, and every one of these feeds Chat,
// whose render is the expensive part of the page.
function keepSet(prev: Set<string>, next: Set<string>): Set<string> {
  return sameSet(prev, next) ? prev : next;
}

function sameMember(a: Member, b: Member): boolean {
  return (
    a.id === b.id &&
    a.username === b.username &&
    a.display === b.display &&
    a.pfp === b.pfp &&
    a.online === b.online &&
    JSON.stringify(a.badges) === JSON.stringify(b.badges)
  );
}

/** `prev` itself when nothing changed, otherwise `next` with the previous
 * object reused for every member who did not change (their rows are memoised
 * on it). */
function mergeMembers(prev: Member[], next: Member[]): Member[] {
  const byId = new Map(prev.map((m) => [m.id, m]));
  let unchanged = prev.length === next.length;
  const merged = next.map((m, i) => {
    const old = byId.get(m.id);
    const keep = old && sameMember(old, m) ? old : m;
    if (keep !== prev[i]) unchanged = false;
    return keep;
  });
  return unchanged ? prev : merged;
}

/** `prev` plus whichever of `list` it lacks; `prev` itself when none are new. */
function addNewMembers(prev: Member[], list: Member[]): Member[] {
  const known = new Set(prev.map((m) => m.id));
  const fresh = list.filter((u) => !known.has(u.id));
  return fresh.length ? [...prev, ...fresh] : prev;
}

type VoiceRoomMember = { userId: string; username: string; pfp: string; serverMuted?: boolean };
function sameVoiceRooms(
  a: Record<string, VoiceRoomMember[]>,
  b: Record<string, VoiceRoomMember[]>,
): boolean {
  const keys = Object.keys(b);
  if (keys.length !== Object.keys(a).length) return false;
  return keys.every((k) => {
    const x = a[k];
    const y = b[k];
    return (
      !!x &&
      x.length === y.length &&
      x.every(
        (p, i) =>
          p.userId === y[i].userId &&
          p.username === y[i].username &&
          p.pfp === y[i].pfp &&
          !!p.serverMuted === !!y[i].serverMuted,
      )
    );
  });
}

/** Pushed rosters for rooms this tab already lists; `prev` itself when none differ. */
function withVoiceRosters(
  prev: Record<string, VoiceRoomMember[]>,
  rooms: { name: string; participants?: VoiceRoomMember[] }[],
): Record<string, VoiceRoomMember[]> {
  let next = prev;
  for (const r of rooms) {
    // Unlisted means this tab's own /api/voice/rooms left it out: not ours to show.
    if (!r.participants || !Object.hasOwn(prev, r.name)) continue;
    if (sameVoiceRooms({ [r.name]: prev[r.name] }, { [r.name]: r.participants })) continue;
    if (next === prev) next = { ...prev };
    next[r.name] = r.participants;
  }
  return next;
}

function sameGifFavs(a: GifFav[], b: GifFav[]): boolean {
  return a.length === b.length && a.every((f, i) => f.id === b[i].id && f.url === b[i].url);
}

// Tailwind's `lg` breakpoint. The members pane is display:none below it, and
// display:none still renders every row in it.
const LG_QUERY = "(min-width: 64rem)";
function subscribeLg(onChange: () => void) {
  const mql = window.matchMedia(LG_QUERY);
  mql.addEventListener("change", onChange);
  return () => mql.removeEventListener("change", onChange);
}
function useIsLg(): boolean {
  return useSyncExternalStore(subscribeLg, () => window.matchMedia(LG_QUERY).matches);
}

const CHECK_PREVIEW_ROWS = 6;

const CHECK_TONE = {
  blocked: {
    pill: "bg-rose-500/15 text-rose-300 ring-rose-500/25",
    label: "blocked",
  },
  clear: {
    pill: "bg-emerald-500/15 text-emerald-300 ring-emerald-500/25",
    label: "unblocked",
  },
  unknown: {
    pill: "bg-amber-500/15 text-amber-300 ring-amber-500/25",
    label: "unknown",
  },
} as const;

const toneFor = (blocked: boolean | null) =>
  blocked === null ? CHECK_TONE.unknown : blocked ? CHECK_TONE.blocked : CHECK_TONE.clear;

/**
 * A `/check` report. Rows are sorted blocked-first and collapsed to six until
 * expanded — a full run is 56 filters, which would otherwise bury the rest of
 * the conversation every time someone checks a link.
 */
function LinkCheckCard({ card }: { card: LinkCheckCardData }) {
  const [expanded, setExpanded] = useState(false);

  const rows = useMemo(() => {
    const rank = (r: LinkCheckRow) => (r.blocked === null ? 2 : r.blocked ? 0 : 1);
    return [...card.results].sort(
      (a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name),
    );
  }, [card.results]);

  const blocked = rows.filter((r) => r.blocked === true).length;
  const clear = rows.filter((r) => r.blocked === false).length;
  const unknown = rows.length - blocked - clear;
  const shown = expanded ? rows : rows.slice(0, CHECK_PREVIEW_ROWS);
  const single = rows.length === 1;

  return (
    <div className="mt-1 w-full max-w-sm rounded-xl border border-(--border-4) bg-(--bg-2) p-3">
      <div className="flex items-baseline gap-2">
        <Search size={13} className="shrink-0 translate-y-0.5 text-(--text-muted)" />
        <p className="min-w-0 flex-1 truncate font-mono text-sm text-(--bright-text)">
          {card.url}
        </p>
        {card.status === "done" && (
          <span className="shrink-0 text-[11px] text-(--text-muted)">
            {rows.length} {rows.length === 1 ? "filter" : "filters"}
          </span>
        )}
      </div>

      {card.status === "loading" && (
        <div className="mt-2.5 flex items-center gap-2 text-xs text-(--text-muted)">
          <span className="h-3 w-3 animate-spin rounded-full border-2 border-(--border-4) border-t-(--accent)" />
          Checking {card.filter ?? "every filter"}…
        </div>
      )}

      {card.status === "error" && (
        <p className="mt-2.5 text-xs text-amber-300">
          {card.error || "Link check failed"}
        </p>
      )}

      {card.status === "done" && (
        <>
          {!single && (
            <>
              {/* Share of filters blocking, so the verdict reads at a glance
                  without counting rows. */}
              <div className="mt-2.5 flex h-1.5 w-full overflow-hidden rounded-full bg-(--bg-3)">
                <div
                  className="bg-rose-500/70"
                  style={{ width: `${(blocked / rows.length) * 100}%` }}
                />
                <div
                  className="bg-emerald-500/60"
                  style={{ width: `${(clear / rows.length) * 100}%` }}
                />
                <div
                  className="bg-amber-500/60"
                  style={{ width: `${(unknown / rows.length) * 100}%` }}
                />
              </div>
              <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-(--text-muted)">
                <span>
                  <b className="text-rose-300">{blocked}</b> blocked
                </span>
                <span>
                  <b className="text-emerald-300">{clear}</b> unblocked
                </span>
                {unknown > 0 && (
                  <span>
                    <b className="text-amber-300">{unknown}</b> unknown
                  </span>
                )}
              </div>
            </>
          )}

          <ul className="mt-2 space-y-0.5">
            {shown.map((r) => {
              const tone = toneFor(r.blocked);
              return (
                <li
                  key={r.filter}
                  className="flex items-center gap-2 rounded-lg px-1.5 py-1 hover:bg-(--bg-3)"
                >
                  <span className="shrink-0 text-sm">{r.emoji}</span>
                  <span className="min-w-0 flex-1 truncate text-xs text-(--text)">
                    {r.name}
                    {single && r.category && (
                      <span className="ml-1.5 text-(--text-muted)">{r.category}</span>
                    )}
                  </span>
                  <span
                    className={`shrink-0 rounded-chip px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide ring-1 ring-inset ${tone.pill}`}
                  >
                    {tone.label}
                  </span>
                </li>
              );
            })}
          </ul>

          {rows.length > CHECK_PREVIEW_ROWS && (
            <button
              onClick={() => setExpanded((v) => !v)}
              className="mt-1.5 flex w-full items-center justify-center gap-1 rounded-lg py-1 text-[11px] text-(--text-muted) hover:bg-(--bg-3) hover:text-(--bright-text)"
            >
              {expanded ? (
                <>
                  <ChevronUp size={12} /> show less
                </>
              ) : (
                <>
                  <ChevronDown size={12} /> show all {rows.length} filters
                </>
              )}
            </button>
          )}
        </>
      )}
    </div>
  );
}

function SharedTrackCard({
  track,
  onPlay,
  onAddToPlaylist,
}: {
  track: Track;
  onPlay: (t: Track) => void;
  onAddToPlaylist: (t: Track) => void;
}) {
  const artwork = safeArtworkUrl(track.artwork);
  return (
    <div className="mt-1 flex w-fit max-w-sm items-center gap-3 rounded-xl border border-(--border-4) bg-(--bg-2) p-2.5">
      {artwork ? (
        <img
          src={artwork}
          loading="lazy"
          decoding="async"
          alt=""
          className="h-12 w-12 shrink-0 rounded-lg object-cover"
        />
      ) : (
        <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-(--bg-3)">
          <Music2 size={16} className="text-(--text-muted)" />
        </div>
      )}
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-(--bright-text)">{track.title}</p>
        <p className="truncate text-xs text-(--text-muted)">{track.artist}</p>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <button
          onClick={() => onPlay(track)}
          title="Play"
          className="flex h-8 w-8 items-center justify-center rounded-lg bg-(--accent) text-black hover:opacity-90"
        >
          <Play size={13} fill="currentColor" strokeWidth={0} />
        </button>
        <button
          onClick={() => onAddToPlaylist(track)}
          title="Add to playlist"
          className="flex h-8 w-8 items-center justify-center rounded-lg text-(--text-muted) hover:bg-(--bg-3) hover:text-(--bright-text)"
        >
          <ListPlus size={14} />
        </button>
      </div>
    </div>
  );
}

function SharedPlaylistCard({
  playlistId,
  authHeaders,
  onSave,
  saved,
}: {
  playlistId: string;
  authHeaders: Record<string, string>;
  onSave: (id: string) => void;
  saved: boolean;
}) {
  const [pl, setPl] = useState<{ name: string; tracks: Track[] } | null>(null);
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/playlists/${playlistId}`, { headers: authHeaders })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (cancelled) return;
        if (data?.playlist) setPl(data.playlist);
        else setMissing(true);
      })
      .catch(() => {
        if (!cancelled) setMissing(true);
      });
    return () => {
      cancelled = true;
    };
  }, [playlistId, authHeaders]);

  if (missing) {
    return (
      <div className="mt-1 w-fit rounded-xl border border-(--border-4) bg-(--bg-2) p-2.5 text-xs text-(--text-muted)">
        This playlist is no longer available.
      </div>
    );
  }
  if (!pl) {
    return (
      <div className="mt-1 h-16 w-64 animate-pulse rounded-xl border border-(--border-4) bg-(--bg-2)" />
    );
  }

  return (
    <div className="mt-1 flex w-fit max-w-sm items-center gap-3 rounded-xl border border-(--border-4) bg-(--bg-2) p-2.5">
      <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-(--bg-3)">
        <ListPlus size={16} className="text-(--text-muted)" />
      </div>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-(--bright-text)">{pl.name}</p>
        <p className="truncate text-xs text-(--text-muted)">
          {pl.tracks.length} {pl.tracks.length === 1 ? "track" : "tracks"}
        </p>
      </div>
      <button
        onClick={() => onSave(playlistId)}
        disabled={saved}
        title={saved ? "Saved" : "Save to my library"}
        className="flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-(--accent) px-3 text-xs font-medium text-black hover:opacity-90 disabled:opacity-50"
      >
        {saved ? <Check size={13} /> : <ListPlus size={13} />}
        {saved ? "Saved" : "Save"}
      </button>
    </div>
  );
}

function PartyInviteCard({
  invite,
  onJoin,
}: {
  invite: PartyInvite;
  onJoin: (partyId: string) => void;
}) {
  const [joined, setJoined] = useState(false);
  const artwork = safeArtworkUrl(invite.track?.artwork);
  return (
    <div className="mt-1 flex w-fit max-w-sm items-center gap-3 rounded-xl border border-(--border-4) bg-(--bg-2) p-2.5">
      {artwork ? (
        <img
          src={artwork}
          loading="lazy"
          decoding="async"
          alt=""
          className="h-12 w-12 shrink-0 rounded-lg object-cover"
        />
      ) : (
        <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-(--bg-3)">
          <Users size={16} className="text-(--text-muted)" />
        </div>
      )}
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-(--bright-text)">
          {invite.hostName}&apos;s listening party
        </p>
        <p className="truncate text-xs text-(--text-muted)">
          {invite.track ? `${invite.track.title} — ${invite.track.artist}` : "Join to listen together"}
        </p>
      </div>
      <button
        onClick={() => {
          onJoin(invite.partyId);
          setJoined(true);
        }}
        disabled={joined}
        title={joined ? "Joined" : "Join party"}
        className="flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-(--accent) px-3 text-xs font-medium text-black hover:opacity-90 disabled:opacity-50"
      >
        {joined ? <Check size={13} /> : <LogIn size={13} />}
        {joined ? "Joined" : "Join"}
      </button>
    </div>
  );
}

// Author name on a chat message. Wears the buyer's username style. Role color
// owns the color slot when there is one — a gradient fill would paint straight
// over it — so the style's own color only shows for someone without a colored
// role. Has to be its own component because the message list renders inside a
// .map(), where a hook can't go.
function MessageAuthorName({
  username,
  display,
  roleColor,
  onClick,
}: {
  username: string;
  /** Shown instead of the handle when set. Kept separate from `username`
   * because the handle is still what identifies the account — the equipped
   * style below is keyed by it, and so are mentions and the profile popover. */
  display?: string;
  roleColor?: string;
  onClick: () => void;
}) {
  const style = useUsernameStyle(username, { color: !roleColor });
  // Messages from deleted accounts are reassigned to the placeholder user
  // (server/lib/retireUser.ts) so history stays readable. Show the friendly
  // name rather than the bare handle the rows carry.
  const label =
    username === "deleted" ? "Deleted User" : display?.trim() || username;
  return (
    <button
      onClick={onClick}
      style={roleColor ? { ...style, color: roleColor } : style}
      className="text-sm font-semibold text-(--bright-text) hover:underline"
    >
      {label}
    </button>
  );
}

// Member-list counterpart of MessageAuthorName, same color rule. A span
// rather than a button because the whole member row is already the button.
function MemberName({
  username,
  label,
  roleColor,
}: {
  username: string;
  label: string;
  roleColor?: string;
}) {
  const style = useUsernameStyle(username, { color: !roleColor });
  return (
    <span
      className="truncate"
      style={roleColor ? { ...style, color: roleColor } : style}
    >
      {label}
    </span>
  );
}

// A message row reads everything it needs from props and reaches every handler
// through one stable `actions` object, so it re-renders only when its own
// message (or its own edit/picker state) changes. Chat itself re-renders on
// every keystroke, typing dot, presence delta and voice tick, and with the rows
// inline each of those was a full pass over up to 400 of them (~15k DOM nodes).
interface MessageActions {
  openProfile: (username: string) => void;
  openMenu: (id: number, x: number, y: number) => void;
  openReactionPicker: (id: number) => void;
  closeReactionPicker: () => void;
  reply: (m: ChatMessage) => void;
  toggleGifFav: (fav: GifFav) => void;
  startEditing: (m: ChatMessage) => void;
  cancelEditing: () => void;
  saveEdit: (id: number, draft: string) => void;
  report: (id: number) => void;
  remove: (id: number) => void;
  toggleReaction: (id: number, emoji: string) => void;
  scrollTo: (id: number) => void;
  openImage: (url: string) => void;
  playTrack: (t: Track) => void;
  toggleTrackMenu: (t: Track) => void;
  addTrackToPlaylist: (playlistId: string, t: Track) => void;
  newPlaylistWithTrack: (t: Track) => void;
  savePlaylist: (id: string) => void;
  joinParty: (partyId: string) => void;
  openPlay: (matchId: string, join?: boolean) => void;
  openThread: (room: string, closed: boolean) => void;
}

// Shared "nothing" values: a fresh `[]`/`{}`/`new Set()` per row per pass would
// defeat the memo on the very rows that have nothing to show.
const NO_USERNAMES = new Set<string>();
const NO_PLAYLISTS: SharePlaylist[] = [];
const PLAYLIST_NAME_MAX = 60;
const NO_META: UserMetaMap = {};

// The draft lives here rather than in Chat: a keystroke in the edit box would
// otherwise re-render the whole page.
function MessageEditBox({
  initial,
  onSave,
  onCancel,
}: {
  initial: string;
  onSave: (draft: string) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  return (
    <div className="mt-0.5">
      <textarea
        value={draft}
        autoFocus
        rows={1}
        onChange={(e) => {
          setDraft(e.target.value);
          e.target.style.height = "auto";
          e.target.style.height = `${e.target.scrollHeight}px`;
        }}
        onFocus={(e) => {
          // Caret at the end, and size the box to the text.
          const len = e.target.value.length;
          e.target.setSelectionRange(len, len);
          e.target.style.height = "auto";
          e.target.style.height = `${e.target.scrollHeight}px`;
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            onCancel();
          } else if (e.key === "Enter" && !e.shiftKey && !window.matchMedia("(hover: none)").matches) {
            // Not on touch: a phone keyboard has no Shift+Enter, so Enter has
            // to stay the newline there and the save link below submits.
            e.preventDefault();
            onSave(draft);
          }
        }}
        className="w-full resize-none rounded-lg border border-(--border-4) bg-(--bg-2) px-2 py-1.5 text-sm text-(--bright-text) outline-none focus:border-(--accent)"
      />
      <p className="mt-1 text-[10px] text-(--text-muted)">
        escape to{" "}
        <button
          type="button"
          onClick={onCancel}
          className="text-(--accent) hover:underline"
        >
          cancel
        </button>
        {" · "}enter to{" "}
        <button
          type="button"
          onClick={() => onSave(draft)}
          className="text-(--accent) hover:underline"
        >
          save
        </button>
      </p>
    </div>
  );
}

// The `:shortcode` matches the composers suggest, shared with the DM composer.
// Pack emoji first: there are a dozen of them against thousands of unicode
// ones, so they'd never make the cut otherwise. Their "char" is the shortcode
// itself — that text is what gets inserted and rendered.
function emojiSuggestions(query: string, idx: EmojiEntry[] | null): [string, string][] {
  return [
    ...searchCustomEmoji(query, 4).map((c) => [c.name, `:${c.name}:`] as [string, string]),
    ...(idx
      ? searchEmojiIndex(idx, query).map((e) => [e.name, e.char] as [string, string])
      : searchEmojis(query)),
  ];
}

function EmojiSuggest({
  query,
  matches,
  sel,
  onHover,
  onPick,
}: {
  query: string;
  matches: [string, string][];
  sel: number;
  onHover: (i: number) => void;
  onPick: (char: string) => void;
}) {
  return (
    <motion.div
      className="absolute bottom-full mb-2 left-4 right-4 w-[95.75%] box-border overflow-hidden rounded-xl border border-(--border-4) bg-(--bg-1) p-1 shadow-xl"
      initial={{ opacity: 0, scale: 0.97 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={{ duration: 0.1 }}
    >
      <p className="px-2 py-1 text-[10px] text-(--text-muted)">Emoji matching :{query}</p>
      {matches.map(([name, char], i) => (
        <button
          key={name}
          onMouseDown={(e) => {
            e.preventDefault();
            onPick(char);
          }}
          // Touch has no mousedown-before-blur problem, so a tap lands here.
          onClick={() => onPick(char)}
          onMouseEnter={() => onHover(i)}
          className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm ${
            i === sel ? "bg-(--bg-3) text-(--bright-text)" : "text-(--text-muted)"
          }`}
        >
          <img src={emojiSrc(char)} alt={char} draggable={false} className="h-5 w-5 object-contain" />
          <span className="truncate">:{name}:</span>
        </button>
      ))}
    </motion.div>
  );
}

// The composer's full emoji panel, shared with the DM composer. Its search box,
// results and catalogue are local so typing in it never re-renders the page.
function EmojiPanel({ onPick, onClose }: { onPick: (emoji: string) => void; onClose: () => void }) {
  const [emojiCatalog, setEmojiCatalog] = useState<EmojiGroup[]>([]);
  const [pickerSearch, setPickerSearch] = useState("");
  const [pickerResults, setPickerResults] = useState<string[]>([]);

  useEffect(() => {
    let cancelled = false;
    loadEmojiCatalog().then((groups) => {
      if (!cancelled) setEmojiCatalog(groups);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Collapsed to distinct characters: the index has one entry per shortcode,
  // so "smile"/"grin"/… would otherwise repeat the same emoji down the grid.
  useEffect(() => {
    // An empty box renders the full grid instead, so stale results are never
    // on screen — no need to clear them here.
    const q = pickerSearch.trim().toLowerCase();
    if (!q) return;
    let cancelled = false;
    (async () => {
      const idx = await loadEmojiIndex();
      if (cancelled) return;
      const seen = new Set<string>();
      const hits: string[] = [];
      for (const e of searchEmojiIndex(idx, q, 400)) {
        if (seen.has(e.char)) continue;
        seen.add(e.char);
        hits.push(e.char);
        if (hits.length >= 120) break;
      }
      setPickerResults(hits);
    })();
    return () => {
      cancelled = true;
    };
  }, [pickerSearch]);

  return (
      <motion.div
        // A squarish panel pinned to the right, over the emoji button,
        // rather than the old full-width strip: every emoji there is
        // needs a tall scroll area, and a full-width one would cover
        // the conversation. Capped by viewport width so it still fits
        // on a phone.
        className="absolute bottom-full right-4 mb-2 flex h-[22rem] w-[20rem] max-w-[calc(100%-2rem)] flex-col overflow-hidden rounded-xl border border-(--border-4) bg-(--bg-1) shadow-xl"
        initial={{ opacity: 0, scale: 0.95, y: 4 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.95, y: 4 }}
        transition={{ duration: 0.12 }}
      >
        <div className="flex items-center gap-2 border-b border-(--border-4) p-2">
          <Search size={14} className="shrink-0 text-(--text-muted)" />
          <input
            // Not on touch: the keyboard would cover the grid.
            autoFocus={!window.matchMedia("(hover: none)").matches}
            value={pickerSearch}
            onChange={(e) => setPickerSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                onClose();
              }
            }}
            placeholder="Search emoji…"
            className="h-7 flex-1 bg-transparent text-sm text-(--bright-text) outline-none placeholder:text-(--text-muted)"
          />
        </div>
        <div className="flex-1 overflow-y-auto p-2">
          {pickerSearch.trim() ? (
            <>
              {(() => {
                const packHits = searchCustomEmoji(
                  pickerSearch.trim(),
                  20,
                );
                if (!packHits.length && !pickerResults.length)
                  return (
                    <p className="py-6 text-center text-xs text-(--text-muted)">
                      No emoji found.
                    </p>
                  );
                return (
                  <div className="grid grid-cols-[repeat(auto-fill,minmax(2rem,1fr))] gap-1">
                    {packHits.map((c) => (
                      <button
                        key={c.name}
                        onClick={() => onPick(`:${c.name}: `)}
                        title={`:${c.name}:`}
                        className="flex items-center justify-center rounded-md p-1 hover:bg-(--bg-3)"
                      >
                        <StillImg
                          src={c.url}
                          alt={`:${c.name}:`}
                          draggable={false}
                          loading="lazy"
                          className="h-6 w-6 object-contain"
                        />
                      </button>
                    ))}
                    {pickerResults.map((e) => (
                      <button
                        key={e}
                        onClick={() => onPick(e)}
                        title={e}
                        className="flex items-center justify-center rounded-md p-1 hover:bg-(--bg-3)"
                      >
                        <img
                          src={twemojiUrl(e)}
                          alt={e}
                          draggable={false}
                          loading="lazy"
                          className="h-6 w-6"
                        />
                      </button>
                    ))}
                  </div>
                );
              })()}
            </>
          ) : (
            <>
              {CUSTOM_EMOJI_PACKS.map((p) => (
                <div key={p.label} className="pb-2">
              <p className="px-0.5 pb-1 text-[10px] font-medium uppercase tracking-wide text-(--text-muted)">
                {p.label}
              </p>
              <div className="grid grid-cols-[repeat(auto-fill,minmax(2rem,1fr))] gap-1">
                {p.emoji.map((c) => (
                  <button
                    key={c.name}
                    onClick={() => onPick(`:${c.name}: `)}
                    title={`:${c.name}:`}
                    className="flex items-center justify-center rounded-md p-1 hover:bg-(--bg-3)"
                  >
                    <StillImg
                      src={c.url}
                      alt={`:${c.name}:`}
                      draggable={false}
                      loading="lazy"
                      className="h-6 w-6 object-contain"
                    />
                  </button>
                ))}
              </div>
                </div>
              ))}
              {/* The catalogue is ~1900 emoji, so every image is lazy:
                  only the rows you scroll to are ever fetched. */}
              {(emojiCatalog.length
                ? emojiCatalog
                : [{ key: "fallback", label: "Emoji", emoji: EMOJIS }]
              ).map((g) => (
                <div key={g.key}>
                  <p className="px-0.5 pt-2 pb-1 text-[10px] font-medium uppercase tracking-wide text-(--text-muted)">
                    {g.label}
                  </p>
                  <div className="grid grid-cols-[repeat(auto-fill,minmax(2rem,1fr))] gap-1">
                    {g.emoji.map((e) => (
                      <button
                        key={e}
                        onClick={() => onPick(e)}
                        title={e}
                        className="flex items-center justify-center rounded-md p-1 hover:bg-(--bg-3)"
                      >
                        <img
                          src={twemojiUrl(e)}
                          alt={e}
                          draggable={false}
                          loading="lazy"
                          className="h-6 w-6"
                        />
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </>
          )}
        </div>
      </motion.div>
  );
}

// The picker's search box and results are local: they used to be Chat state, so
// typing a query re-rendered every message row.
function MessageReactionPicker({
  onPick,
  onClose,
  below = false,
}: {
  onPick: (emoji: string) => void;
  onClose: () => void;
  /** Opens under the row: a DM near the top of a short thread has no room above. */
  below?: boolean;
}) {
  const [search, setSearch] = useState("");
  const [results, setResults] = useState<EmojiEntry[]>([]);

  // Searches the same lazily-fetched emojibase index the composer's
  // `:shortcode` autocomplete uses, so opening it the first time may need a
  // network round-trip.
  useEffect(() => {
    // An empty query renders the default grid instead, so leftover results
    // never show — no need to clear them here.
    const q = search.trim().toLowerCase();
    if (!q) return;
    let cancelled = false;
    (async () => {
      const idx = await loadEmojiIndex();
      if (cancelled) return;
      // The index has one entry per shortcode, so the same emoji can match
      // several times ("smile"/"grin"/…) — collapse to distinct characters.
      const seen = new Set<string>();
      const hits: EmojiEntry[] = [];
      for (const e of searchEmojiIndex(idx, q, 240)) {
        if (seen.has(e.char)) continue;
        seen.add(e.char);
        hits.push(e);
        if (hits.length >= 60) break;
      }
      setResults(hits);
    })();
    return () => {
      cancelled = true;
    };
  }, [search]);

  return (
    <motion.div
      // Anchored above the hover toolbar (which now floats at
      // -top-3) instead of below it: opening the picker used to
      // drop a 64-wide panel straight over the following
      // messages. bottom-full + mb-3 clears the toolbar exactly.
      // z-30 keeps it over the toolbar's z-10.
      className={`absolute right-2 z-30 w-64 rounded-xl border border-(--border-4) bg-(--bg-1) p-1.5 shadow-xl ${below ? "top-full mt-1" : "bottom-full mb-3"}`}
      initial={{ opacity: 0, scale: 0.95, y: 4 }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.95, y: 4 }}
      transition={{ duration: 0.12 }}
    >
      <div className="flex gap-1">
        {QUICK_REACTIONS.map((e) => (
          <button
            key={e}
            onClick={() => onPick(e)}
            className="flex items-center justify-center rounded-md p-1 hover:bg-(--bg-3)"
          >
            <img
              src={twemojiUrl(e)}
              alt={e}
              draggable={false}
              loading="lazy"
              decoding="async"
              className="h-5 w-5"
            />
          </button>
        ))}
      </div>
      <input
        // Not on touch: focus brings the keyboard up over the picker that was
        // just opened.
        autoFocus={!window.matchMedia("(hover: none)").matches}
        value={search}
        onChange={(ev) => setSearch(ev.target.value)}
        onKeyDown={(ev) => {
          if (ev.key === "Escape") onClose();
        }}
        placeholder="Search emoji…"
        className="mt-1.5 w-full rounded-md border border-(--border-4) bg-(--bg-2) px-2 py-1 text-xs text-(--text) outline-none placeholder:text-(--text-muted) focus:border-(--accent)"
      />
      <div className="mt-1.5 grid max-h-44 grid-cols-[repeat(auto-fill,minmax(1.75rem,1fr))] gap-0.5 overflow-y-auto">
        {/* Pack emoji lead, so `:d_…:` shows up before the
            thousands of unicode ones it would drown in. A
            reaction is stored as its shortcode text. */}
        {(search.trim()
          ? [
              ...searchCustomEmoji(search.trim(), 12).map(
                (c) => `:${c.name}:`,
              ),
              ...results.map((r) => r.char),
            ]
          : [
              ...CUSTOM_EMOJI.map((c) => `:${c.name}:`),
              ...EMOJIS,
            ]
        ).map((e, idx) => (
          <button
            key={`${e}-${idx}`}
            onClick={() => onPick(e)}
            className="flex items-center justify-center rounded-md p-1 hover:bg-(--bg-3)"
          >
            <img
              src={emojiSrc(e)}
              alt={e}
              draggable={false}
              loading="lazy"
              decoding="async"
              className="h-5 w-5 object-contain"
            />
          </button>
        ))}
      </div>
      {search.trim() &&
        results.length === 0 &&
        searchCustomEmoji(search.trim(), 1).length ===
          0 && (
          <p className="px-1 pb-0.5 text-[10px] text-(--text-muted)">
            No emoji found
          </p>
        )}
    </motion.div>
  );
}

interface MessageRowProps {
  m: ChatMessage;
  grouped: boolean;
  /** The replied-to message's name and text, as primitives so an edit or a
   * reaction on that other message does not re-render this row. */
  replyUsername: string | undefined;
  replyContent: string | undefined;
  pingsMe: boolean;
  highlighted: boolean;
  isMine: boolean;
  canDelete: boolean;
  canManagePoll: boolean;
  avatarSrc: string;
  display: string | undefined;
  roleColor: string | undefined;
  metaBadges: BadgeEntry[] | undefined;
  gifFavId: string | null;
  gifFaved: boolean;
  editing: boolean;
  pickerOpen: boolean;
  /** Only rows containing an "@" get the real set; the rest get an empty one
   * so a members refresh cannot re-render them. */
  usernames: Set<string>;
  pollRefreshKey: number;
  savedShare: boolean;
  /** Null unless this row is a shared track, for the same reason. */
  trackAddMenu: Track | null;
  sharePlaylists: SharePlaylist[];
  meId: string | undefined;
  /** Only rows with reactions get the real map. */
  reactorMeta: UserMetaMap;
  authHeaders: Record<string, string>;
  actions: MessageActions;
}

const MessageRow = memo(function MessageRow({
  m,
  grouped,
  replyUsername,
  replyContent,
  pingsMe,
  highlighted,
  isMine,
  canDelete,
  canManagePoll,
  avatarSrc,
  display,
  roleColor,
  metaBadges,
  gifFavId,
  gifFaved,
  editing,
  pickerOpen,
  usernames,
  pollRefreshKey,
  savedShare,
  trackAddMenu,
  sharePlaylists,
  meId,
  reactorMeta,
  authHeaders,
  actions,
}: MessageRowProps) {
  // The picker's AnimatePresence only exists for a row that has opened it (and
  // until its fade-out ends), instead of one per row in the list.
  const [pickerMounted, setPickerMounted] = useState(false);
  if (pickerOpen && !pickerMounted) setPickerMounted(true);
  const badges = useMemo(() => metaBadges ?? parseBadges(m.badges), [metaBadges, m.badges]);
  const body = useMemo(
    () =>
      renderContent(
        m.content,
        usernames,
        actions.openProfile,
        !!m.mentionsEveryone,
        !!m.mentionsStaff,
      ),
    [m.content, usernames, actions, m.mentionsEveryone, m.mentionsStaff],
  );
  return (
    <div
      id={`msg-${m.id}`}
      className={`relative flex gap-3 ${grouped ? "mt-0.5" : "mt-4"} group rounded-md transition-colors ${
        // A ping is amber, not the accent: on the rose and mono themes an
        // accent tint over the page is too close to a plain row to catch.
        pingsMe
          ? "border-l-2 border-amber-400 bg-amber-400/10 pl-2"
          : highlighted
            ? "border-l-2 border-(--accent) bg-(--accent)/5 pl-2"
            : "hover:bg-(--bg-1)/40"
      }`}
      onContextMenu={(e) => {
        // Links, the edit box and shift+right-click keep the
        // browser's own menu (copy link address, paste, spellcheck).
        if (e.shiftKey || (e.target as HTMLElement).closest("a, textarea, input")) return;
        e.preventDefault();
        actions.openMenu(m.id, e.clientX, e.clientY);
      }}
    >
      <div className="absolute right-2 -top-3 z-10 flex scale-95 items-center gap-0.5 rounded-md border border-(--border-4) bg-(--bg-3) p-0.5 opacity-0 transition-all duration-150 pointer-events-none group-hover:scale-100 group-hover:opacity-100 group-hover:pointer-events-auto touch:hidden">
        <button
          onClick={() => actions.openReactionPicker(m.id)}
          title="Add reaction"
          className="rounded p-1 text-(--text-muted) hover:bg-(--bg-2) hover:text-(--bright-text)"
        >
          <Smile size={13} />
        </button>
        <button
          onClick={() => actions.reply(m)}
          title="Reply"
          className="rounded p-1 text-(--text-muted) hover:bg-(--bg-2) hover:text-(--bright-text)"
        >
          <Reply size={13} />
        </button>
        {gifFavId && (
          <button
            onClick={() => actions.toggleGifFav({ id: gifFavId, url: m.imageUrl! })}
            title={gifFaved ? "Remove from favorites" : "Favorite GIF"}
            aria-label={gifFaved ? "Remove from favorites" : "Favorite GIF"}
            className={`rounded p-1 hover:bg-(--bg-2) ${gifFaved ? "text-(--accent)" : "text-(--text-muted) hover:text-(--bright-text)"}`}
          >
            <Star size={13} fill={gifFaved ? "currentColor" : "none"} />
          </button>
        )}
        {isMine && (
          <button
            onClick={() => actions.startEditing(m)}
            title="Edit message"
            className="rounded p-1 text-(--text-muted) hover:bg-(--bg-2) hover:text-(--bright-text)"
          >
            <Pencil size={13} />
          </button>
        )}
        {!isMine && (
          <button
            onClick={() => actions.report(m.id)}
            title="Report message"
            className="rounded p-1 text-(--text-muted) hover:bg-(--bg-2) hover:text-(--bright-text)"
          >
            <Flag size={13} />
          </button>
        )}
        {canDelete && (
          <button
            onClick={() => actions.remove(m.id)}
            title="Delete message"
            className="rounded p-1 text-(--text-muted) hover:bg-rose-500/20 hover:text-rose-400"
          >
            <Trash2 size={13} />
          </button>
        )}
      </div>

      {pickerMounted && (
        <AnimatePresence onExitComplete={() => setPickerMounted(false)}>
          {pickerOpen && (
            <MessageReactionPicker
              onPick={(emoji) => actions.toggleReaction(m.id, emoji)}
              onClose={actions.closeReactionPicker}
            />
          )}
        </AnimatePresence>
      )}

      <div className="w-10 shrink-0">
        {!grouped && (
          <DecoratedAvatar
            src={avatarSrc}
            size={40}
            username={m.username}
            animateOnHover
            onClick={() => actions.openProfile(m.username)}
            wrapClassName="mt-0.5"
            className="rounded-full object-cover"
          />
        )}
      </div>
      <div className="min-w-0 flex-1">
        {m.replyToId != null && (
          <button
            onClick={() => actions.scrollTo(m.replyToId as number)}
            className="mb-0.5 flex max-w-full items-center gap-1.5 text-[11px] text-(--text-muted) hover:text-(--text)"
          >
            <Reply size={11} className="shrink-0 rotate-180" />
            <span className="font-medium">
              {replyUsername ?? "message"}
            </span>
            <span className="truncate opacity-80">
              {replyContent || "Jump to message"}
            </span>
          </button>
        )}
        {!grouped && (
          <div className="flex items-center gap-2">
            <MessageAuthorName
              username={m.username}
              display={display}
              roleColor={roleColor}
              onClick={() => actions.openProfile(m.username)}
            />
            <TrustedMark roles={badges} className="-ml-1" />

            <Badges roles={badges} />
            <NameTag username={m.username} />
            <span className="text-[10px] text-(--text-muted)">
              {formatTime(m.sentAt)}
            </span>
          </div>
        )}
        {editing ? (
          <MessageEditBox
            initial={m.content}
            onSave={(draft) => actions.saveEdit(m.id, draft)}
            onCancel={actions.cancelEditing}
          />
        ) : (
          // A /check card is a message with no text, and resolving
          // it from loading to result stamps editedAt — without the
          // card check that renders an empty line reading "(edited)"
          // above a message nobody edited.
          !m.playJson && (m.content || (m.editedAt && !m.linkCheckJson)) && (
            <p className="whitespace-pre-wrap break-words text-sm text-(--text)">
              {body}
              {m.editedAt && (
                <span
                  className="ml-1 align-baseline text-[10px] text-(--text-muted)"
                  title={`Edited ${formatTime(m.editedAt)}`}
                >
                  (edited)
                </span>
              )}
            </p>
          )
        )}
        {m.imageUrl && (
          <button
            type="button"
            onClick={() => actions.openImage(m.imageUrl!)}
            className="mt-1 block w-fit cursor-zoom-in max-sm:max-w-full"
          >
            <StillImg
              src={mediaUrl(m.imageUrl)}
              still={giphyStillUrl(m.imageUrl)}
              alt="attachment"
              // Uploads are kept at full size, so a channel full of photos
              // used to decode all of them up front and hold them until trimmed.
              loading="lazy"
              decoding="async"
              className="max-h-80 max-w-sm rounded-lg border border-(--border-4) object-cover max-sm:max-w-full"
            />
          </button>
        )}
        {m.trackShareJson && (
          <>
            {(() => {
              let parsed: Track | null = null;
              try {
                parsed = JSON.parse(m.trackShareJson);
              } catch {
                parsed = null;
              }
              if (!parsed) return null;
              const track = parsed;
              return (
                <div className="relative">
                  <SharedTrackCard
                    track={track}
                    onPlay={actions.playTrack}
                    onAddToPlaylist={() => actions.toggleTrackMenu(track)}
                  />
                  {trackAddMenu?.id === track.id && (
                    <div className="absolute left-0 top-full z-10 mt-1 w-56 rounded-xl border border-(--border-4) bg-(--bg-1) p-1 shadow-xl">
                      {sharePlaylists.length === 0 ? (
                        <p className="px-2 py-2 text-xs text-(--text-muted)">
                          No playlists yet.
                        </p>
                      ) : (
                        sharePlaylists.map((p) => (
                          <button
                            key={p.id}
                            onClick={() => actions.addTrackToPlaylist(p.id, track)}
                            className="block w-full truncate rounded-lg px-2 py-1.5 text-left text-xs text-(--text) hover:bg-(--bg-2) hover:text-(--bright-text)"
                          >
                            {p.name}
                          </button>
                        ))
                      )}
                      <button
                        onClick={() => actions.newPlaylistWithTrack(track)}
                        className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-xs text-(--text) hover:bg-(--bg-3) hover:text-(--bright-text)"
                      >
                        <Plus size={14} />
                        New playlist
                      </button>
                    </div>
                  )}
                </div>
              );
            })()}
          </>
        )}
        {m.linkCheckJson &&
          (() => {
            const card = parseLinkCheck(m.linkCheckJson);
            return card ? <LinkCheckCard card={card} /> : null;
          })()}
        {m.pollId && (
          <PollCard
            pollId={m.pollId}
            authHeaders={authHeaders}
            canManage={canManagePoll}
            refreshKey={pollRefreshKey}
          />
        )}
        {m.casinoJson && (
          <CasinoCard json={m.casinoJson} messageId={m.id} meId={meId} authHeaders={authHeaders} />
        )}
        {m.playJson && <PlayCard json={m.playJson} onOpen={actions.openPlay} onThread={actions.openThread} />}
        {m.sharedPlaylistId && (
          <SharedPlaylistCard
            playlistId={m.sharedPlaylistId}
            authHeaders={authHeaders}
            onSave={actions.savePlaylist}
            saved={savedShare}
          />
        )}
        {m.partyInviteJson && (
          <>
            {(() => {
              let invite: PartyInvite | null = null;
              try {
                invite = JSON.parse(m.partyInviteJson);
              } catch {
                invite = null;
              }
              if (!invite) return null;
              return <PartyInviteCard invite={invite} onJoin={actions.joinParty} />;
            })()}
          </>
        )}
        {m.reactions && m.reactions.length > 0 && (
          <div className="mt-1 flex flex-wrap gap-1">
            {m.reactions.map((g) => (
              <ReactionPill
                key={g.emoji}
                emoji={g.emoji}
                src={emojiSrc(g.emoji)}
                mine={!!meId && g.userIds.includes(meId)}
                onToggle={() => actions.toggleReaction(m.id, g.emoji)}
                reactors={g.userIds.map((id) => {
                  const u = reactorMeta[id];
                  return {
                    id,
                    name: u?.display || u?.username || "Unknown user",
                    avatar: u?.avatarUrl ? `${u.avatarUrl}?v=${u.v}` : "",
                  };
                })}
              />
            ))}
          </div>
        )}
      </div>
      {/* Touch has no hover to raise the toolbar, so this opens the menu a
          right-click does. In the flow, not floated over the text. -my-1 keeps
          a one-line row near its old height; go no further, the buttons of two
          such rows already share 6px and Delete is one tap in. */}
      <button
        type="button"
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          actions.openMenu(m.id, r.left, r.bottom);
        }}
        aria-label="Message options"
        title="Message options"
        className="hidden touch:flex -mx-2 -my-1 h-8 w-8 shrink-0 items-center justify-center rounded-lg text-(--text-muted) hover:bg-(--bg-3) hover:text-(--bright-text) transition-colors"
      >
        <MoreHorizontal size={16} />
      </button>
    </div>
  );
});

// Below this many the offline section shows everything; above it, the first
// OFFLINE_PREVIEW behind a "Show all" button. The server sends up to a thousand
// offline rows and each is a button, an avatar and two hooks.
const OFFLINE_PREVIEW = 100;

const MemberRow = memo(function MemberRow({
  m,
  isOnline,
  isIdle,
  roleColor,
  metaBadges,
  onOpenProfile,
}: {
  m: Member;
  isOnline: boolean;
  isIdle: boolean;
  roleColor: string | undefined;
  metaBadges: BadgeEntry[] | undefined;
  onOpenProfile: (username: string) => void;
}) {
  return (
    <button
      onClick={() => onOpenProfile(m.username)}
      className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm text-(--text-muted) hover:bg-(--bg-2) hover:text-(--text)"
    >
      <span className="relative shrink-0">
        <DecoratedAvatar
          src={m.pfp}
          size={28}
          username={m.username}
          animateOnHover
          wrapClassName={isOnline ? "" : "opacity-50"}
          className="rounded-full object-cover"
        />
        <span
          title={isOnline && isIdle ? "Idle" : undefined}
          className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-(--bg-1) ${
            isOnline
              ? isIdle
                ? "bg-amber-500"
                : "bg-emerald-500"
              : "bg-(--text-muted)"
          }`}
        />
      </span>
      <span className="flex min-w-0 flex-1 flex-col items-start gap-0.5">
        <span className="flex w-full min-w-0 items-center gap-1.5">
          <MemberName
            username={m.username}
            label={m.display || m.username}
            roleColor={roleColor}
          />
          <TrustedMark roles={metaBadges ?? parseBadges(m.badges)} size={14} className="-ml-0.5" />
          {/* Role chips only: a tag beside every name made the list a wall
              of chips, and the profile card shows them anyway. */}
          <Badges
            roles={metaBadges ?? parseBadges(m.badges)}
            rolesOnly
            className="shrink-0 gap-0.5 [&_span]:px-1 [&_span]:py-0 [&_span]:text-[9px]"
          />
        </span>
        {/* No token: a row remounts whenever someone comes online, and its own
            fetch made every chat tab ask at once. The sidebar's shared
            snapshot and friends' pushes fill this in. */}
        {isOnline ? <ActivityInline userId={m.id} /> : null}
      </span>
    </button>
  );
});

// Its own component so the composer, typing dots and message traffic do not
// re-render the member list; it re-renders for presence, member and role
// changes only. The grouping and sorting are memoised on those same inputs.
const MembersSidebar = memo(function MembersSidebar({
  members,
  online,
  idle,
  topRoles,
  roleColors,
  userMeta,
  token,
  isMobile,
  onOpenProfile,
  onCloseMobile,
}: {
  members: Member[];
  online: Set<string>;
  idle: Set<string>;
  topRoles: Record<string, { name: string; color: string | null; position: number }>;
  roleColors: Record<string, string>;
  userMeta: UserMetaMap;
  token: string | null;
  isMobile: boolean;
  onOpenProfile: (username: string) => void;
  onCloseMobile: () => void;
}) {
  // The list puts people with a status first (activeFirst below); this
  // re-sorts it when statuses change.
  const revision = useActivityRevision();
  const rootRef = useRef<HTMLElement>(null);
  // Strangers' statuses are never pushed. One shared snapshot a minute while
  // this list is on screen replaced a request per newly online id from every
  // chat tab.
  useEffect(() => fetchPublicActivities(token), [token]);
  useVisiblePoll(() => fetchPublicActivities(token), PUBLIC_ACTIVITY_POLL_MS, rootRef);
  const [showAllOffline, setShowAllOffline] = useState(false);

  const { onlineGroups, offlineList } = useMemo(() => {
    const onlineList = members.filter((m) => online.has(m.id));
    const offlineList = members.filter((m) => !online.has(m.id));

    const NO_ROLE = " online";
    const groups = new Map<
      string,
      { label: string; position: number; color: string | null; rows: Member[] }
    >();
    for (const m of onlineList) {
      const tr = topRoles[m.id];
      const key = tr ? tr.name : NO_ROLE;
      if (!groups.has(key))
        groups.set(key, {
          label: tr ? tr.name : "Online",
          position: tr ? tr.position : -Infinity,
          color: tr ? tr.color : null,
          rows: [],
        });
      groups.get(key)!.rows.push(m);
    }
    const onlineGroups = [...groups.values()].sort(
      (a, b) =>
        b.position - a.position || a.label.localeCompare(b.label),
    );
    return { onlineGroups, offlineList };
  }, [members, online, topRoles]);

  const sortedGroups = useMemo(() => {
    // activeFirst reads a module-level store the memo cannot see; the revision
    // is what says it changed.
    void revision;
    return onlineGroups.map((g) => ({ ...g, rows: activeFirst(g.rows) }));
  }, [onlineGroups, revision]);

  const row = (m: Member, isOnline: boolean) => (
    <MemberRow
      key={m.id}
      m={m}
      isOnline={isOnline}
      isIdle={isOnline && idle.has(m.id)}
      roleColor={roleColors[m.id]}
      metaBadges={userMeta[m.id]?.badges}
      onOpenProfile={onOpenProfile}
    />
  );
  const offlineShown = showAllOffline ? offlineList : offlineList.slice(0, OFFLINE_PREVIEW);

  const panel = (
    <aside
      ref={rootRef}
      className={
        isMobile
          ? "flex h-full w-72 max-w-[85vw] shrink-0 flex-col bg-(--bg-1)"
          : "hidden w-56 shrink-0 flex-col border-l border-(--border-4) bg-(--bg-1) lg:flex"
      }
    >
      <div className="flex h-14 shrink-0 items-center gap-2 border-b border-(--border-4) px-4">
        <Users size={16} className="text-(--text-muted)" />
        <span className="flex-1 text-sm font-semibold text-(--bright-text)">
          Members
        </span>
        {isMobile && (
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Close members"
            className="flex h-8 w-8 items-center justify-center rounded-md text-(--text-muted) hover:bg-(--bg-2) hover:text-(--bright-text)"
          >
            <X size={16} />
          </button>
        )}
      </div>
      <div className="flex-1 overflow-y-auto p-2">
        {sortedGroups.map((g) => (
          <div key={g.label} className="mb-1">
            <p
              className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-(--text-muted)"
              style={g.color ? { color: g.color } : undefined}
            >
              {g.label} — {g.rows.length}
            </p>
            {g.rows.map((m) => row(m, true))}
          </div>
        ))}
        {offlineList.length > 0 && (
          <p className="mt-2 px-2 py-1 text-[10px] uppercase tracking-wide text-(--text-muted)">
            Offline — {offlineList.length}
          </p>
        )}
        {offlineShown.map((m) => row(m, false))}
        {offlineList.length > offlineShown.length && (
          <button
            type="button"
            onClick={() => setShowAllOffline(true)}
            className="mt-1 flex h-8 w-full items-center justify-center rounded-lg border border-(--border-4) bg-(--bg-2) px-3 text-xs font-medium text-(--bright-text) transition-colors hover:bg-(--bg-3)"
          >
            Show all offline ({offlineList.length})
          </button>
        )}
        {members.length === 0 && (
          <p className="px-2 py-3 text-xs text-(--text-muted)">
            No members.
          </p>
        )}
      </div>
    </aside>
  );
  if (!isMobile) return panel;
  return (
    <div
      className="fixed inset-0 z-40 flex justify-end bg-black/50"
      onClick={onCloseMobile}
    >
      <div onClick={(e) => e.stopPropagation()} className="h-full shadow-2xl">
        {panel}
      </div>
    </div>
  );
});

export default function Chat({
  onNetworkChange,
}: {
  onNetworkChange?: (network: "cherri") => void;
} = {}) {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const initialRoomRef = useRef(searchParams.get("room"));
  const token = useMemo(() => getSessionToken(), []);

  // not signed in → straight to login
  useEffect(() => {
    if (!token) navigate("/login?next=/chat", { replace: true });
  }, [token, navigate]);
  const authHeaders = useMemo<Record<string, string>>(() => {
    const h: Record<string, string> = {};
    if (token) h.Authorization = `Bearer ${token}`;
    return h;
  }, [token]);

  const voice = useVoice(authHeaders);
  // Stable (a useCallback with stable deps), so the event effect can use it.
  const leaveVoice = voice.leave;

  const hangUp = useCallback(async () => {
    await voice.leave();
  }, [voice]);

  const [me, setMe] = useState<Me | null>(null);
  const [network, setNetwork] = useState<ChatNetwork>(() => {
    const stored = localStorage.getItem("chat_network");
    // Only accept a value that still matches a currently-enabled option, so an
    // old/renamed/disabled entry (e.g. "vortex") doesn't silently strand the
    // user on a broken tab.
    const opt = NETWORK_OPTIONS.find((n) => n.id === stored);
    if (opt && !opt.disabled) return opt.id;
    return "cherri";
  });
  const [showNetworkMenu, setShowNetworkMenu] = useState(false);
  useEffect(() => {
    localStorage.setItem("chat_network", network);
  }, [network]);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [view, setView] = useState<"channels" | "friends" | "dms">("channels");
  // Playables, inside chat: the channel list stays beside it. Null means the hub.
  const [playOpen, setPlayOpen] = useState(false);
  const [playMatch, setPlayMatch] = useState<string | null>(null);
  const [playCode, setPlayCode] = useState<string | null>(null);
  const [playJoin, setPlayJoin] = useState<string | null>(null);
  const [playAllowed, setPlayAllowed] = useState(false);
  const [threadRoom, setThreadRoom] = useState<{ room: string; closed: boolean } | null>(null);
  const showPlay = playOpen && view === "channels";
  useEffect(() => {
    let live = true;
    void playFetch<PlayMe>("/api/play/me")
      .then((me) => live && setPlayAllowed(me.open))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  const [channels, setChannels] = useState<ChatChannel[]>([]);
  const [active, setActive] = useState<string | null>(null);
  useEffect(() => {
    if (active) localStorage.setItem("chat_last_channel", active);
  }, [active]);
  const isMobile = useIsMobile();
  const isLg = useIsLg();
  const [mobileShowList, setMobileShowList] = useState(true);
  const [mobileMembersOpen, setMobileMembersOpen] = useState(false);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const [voiceRooms, setVoiceRooms] = useState<
    Record<string, { userId: string; username: string; pfp: string; serverMuted?: boolean }[]>
  >({});
  // Bumped by the voice_rooms_changed notify event so the roster refetches
  // on a change instead of polling every few seconds.
  const [voiceRoomsTick, setVoiceRoomsTick] = useState(0);
  // The notify handler's effect doesn't rerun on voice changes, so it reads the
  // rooms this tab lists from here.
  const voiceRoomsRef = useRef(voiceRooms);
  useEffect(() => {
    voiceRoomsRef.current = voiceRooms;
  }, [voiceRooms]);
  const activeMountedRef = useRef(false);
  useEffect(() => {
    if (!activeMountedRef.current) {
      activeMountedRef.current = true;
      return;
    }
    setMobileShowList(false);
    setMobileSearchOpen(false);
    setMobileMembersOpen(false);
  }, [active]);
  const [friends, setFriends] = useState<Friend[]>([]);
  const [incoming, setIncoming] = useState<Friend[]>([]);
  const [outgoing, setOutgoing] = useState<Friend[]>([]);
  const [blocked, setBlocked] = useState<BlockedUser[]>([]);
  // Message ids the user chose to reveal despite the sender being blocked.
  const [revealedBlocked, setRevealedBlocked] = useState<Set<number>>(
    () => new Set(),
  );
  // Fast membership test for hiding blocked users' messages in channels.
  const blockedIds = useMemo(
    () => new Set(blocked.map((b) => b.user.id)),
    [blocked],
  );
  const [friendQuery, setFriendQuery] = useState("");
  const [friendAddState, setFriendAddState] = useState("");
  useEffect(() => {
    const token = getSessionToken();
    if (!token) return;
    const ids: string[] = [];
    for (const f of friends) ids.push(f.user.id);
    // Your own status is pushed only when it changes, so after a reload it
    // comes from here (the public snapshot leaves out a friends-only one).
    if (me?.id) ids.push(me.id);
    if (!ids.length) return;
    void fetchActivities(token, Array.from(new Set(ids)));
  }, [friends, me?.id]);
  const [myPerms, setMyPerms] = useState(0);
  const [mediaRevoked, setMediaRevoked] = useState(false);
  // pollId -> bump counter. A poll_update carries the total and the closed
  // flag (kept in lib/pollRefresh) but never the split, which differs for every
  // viewer, so the bump nudges the matching card to refetch when it has to.
  const [pollRefresh, setPollRefresh] = useState<Record<string, number>>({});
  const [pollDraft, setPollDraft] = useState<PollDraft | null>(null);
  const [composingPoll, setComposingPoll] = useState(false);
  const [chatBan, setChatBan] = useState<{
    banned: boolean;
    reason: string | null;
    until: string | null;
    appealable: boolean;
  } | null>(() => {
    // Dev preview: /chat?banned=1 forces the ban screen without a real ban.
    // The appeal will still POST for real (with auth) if you submit it.
    // Read via the router, not window.location: as a Cherri tab this page
    // runs on a memory router and the address bar belongs to the shell.
    if (searchParams.get("banned") === "1") {
      return {
        banned: true,
        reason: "Preview mode — no real ban is in effect.",
        until: null,
        appealable: true,
      };
    }
    return null;
  });
  const [roleColors, setRoleColors] = useState<Record<string, string>>({});
  const [topRoles, setTopRoles] = useState<
    Record<string, { name: string; color: string | null; position: number }>
  >({});
  const [showRoles, setShowRoles] = useState(false);
  const [showModTools, setShowModTools] = useState(false);
  // Both the roles modal and the mod panel's Roles tab can recolour a role,
  // and nothing pushes that to this page.
  const refreshRoleColors = useCallback(() => {
    fetch("/api/roles/colors", { headers: authHeaders })
      .then((r) => (r.ok ? r.json() : null))
      .then((c) => c && setRoleColors(c))
      .catch(() => {});
  }, [authHeaders]);
  const closeModTools = useCallback(() => {
    setShowModTools(false);
    refreshRoleColors();
  }, [refreshRoleColors]);
  const [profileRoles, setProfileRoles] = useState<Role[]>([]);
  const [allRoles, setAllRoles] = useState<Role[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  // The sidebar is `members ∩ online`. Presence stays live, but the member
  // list used to be a one-shot snapshot, so anyone who came online after the
  // page loaded could never appear while everyone who left did: the online
  // count only ever fell until a refresh. Refetched on a timer and whenever
  // presence reports someone the snapshot does not know.
  const membersRef = useRef<Member[]>([]);
  useEffect(() => {
    membersRef.current = members;
  }, [members]);
  // Word-filter notices for rooms not on screen, replayed when the room opens.
  const filteredByRoomRef = useRef(new Map<string, ChatMessage[]>());
  const filteredSeqRef = useRef(0);
  const [online, setOnline] = useState<Set<string>>(new Set());
  const [idle, setIdle] = useState<Set<string>>(new Set());
  // Live per-user badge/avatar overrides, keyed by userId. Populated on
  // bootstrap and kept fresh via "user_meta" pushes so already-rendered
  // messages reflect role/badge/pfp changes without a page reload.
  const [userMeta, setUserMeta] = useState<UserMetaMap>({});
  // Free-form lengths for the profile card's timeout and ban controls.
  // Held here and not in ProfileModPanel, which is remounted per card: a
  // length typed for one person is still there on the next card.
  const [modMuteLength, setModMuteLength] = useState("");
  const [staffRecord, setStaffRecord] = useState(() => readSettings().staffRecord);
  useEffect(() => onSettingsChange((s) => setStaffRecord(s.staffRecord)), []);
  // Each pill re-reads when the other acts: a timeout from the staff panel
  // belongs in the Record's staff log, and undoing an autoban in the Record
  // changes the ban line the panel shows.
  const [recordTicks, setRecordTicks] = useState({ panel: 0, record: 0 });
  const bumpRecord = useCallback(() => setRecordTicks((t) => ({ ...t, record: t.record + 1 })), []);
  const bumpPanel = useCallback(() => setRecordTicks((t) => ({ ...t, panel: t.panel + 1 })), []);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  // Mirror of `messages` so the SSE handler (a stable closure) can read the
  // latest list without re-subscribing on every change.
  const messagesRef = useRef<ChatMessage[]>([]);
  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);
  const [input, setInput] = useState("");
  const [casinoHelpOpen, setCasinoHelpOpen] = useState(false);
  // Per-target unread ping counts. Keys: "ch:<name>" for channels.
  const [unread, setUnread] = useState<Record<string, number>>({});
  // Channels with unread (non-ping) activity — shown as a dot. Keys: "ch:<name>".
  const [activity, setActivity] = useState<Set<string>>(new Set());
  // Muted channels hide that dot; @mentions still badge and ping, like Discord.
  const [muted, setMuted] = useState(() => new Set(readSettings().mutedChannels));
  useEffect(
    () => onSettingsChange((s) => setMuted((prev) => keepSet(prev, new Set(s.mutedChannels)))),
    [],
  );
  const [gifFavs, setGifFavs] = useState(() => readSettings().gifFavorites);
  useEffect(
    () =>
      onSettingsChange((s) =>
        setGifFavs((prev) => (sameGifFavs(prev, s.gifFavorites) ? prev : s.gifFavorites)),
      ),
    [],
  );
  const gifFavIds = useMemo(() => new Set(gifFavs.map((f) => f.id)), [gifFavs]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [categories, setCategories] = useState<Category[]>([]);
  const [collapsedCats, setCollapsedCats] = useState<Set<number>>(new Set());
  const [settingsChannel, setSettingsChannel] = useState<ChannelLike | null>(
    null,
  );
  const dragChannel = useRef<string | null>(null);
  const dragCategory = useRef<number | null>(null);
  const [replyingTo, setReplyingTo] = useState<ChatMessage | null>(null);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [showEmoji, setShowEmoji] = useState(false);
  const [emojiToken, setEmojiToken] = useState<{
    start: number;
    query: string;
  } | null>(null);
  const [emojiMatches, setEmojiMatches] = useState<[string, string][]>([]);
  const [emojiSel, setEmojiSel] = useState(0);
  // The picker's own catalogue and search box, separate from the composer's
  // `:shortcode` autocomplete above.
  const emojiIndexRef = useRef<EmojiEntry[] | null>(null);
  const [mentionToken, setMentionToken] = useState<{
    start: number;
    query: string;
  } | null>(null);
  const [mentionMatches, setMentionMatches] = useState<MentionItem[]>([]);
  const [mentionSel, setMentionSel] = useState(0);
  const [showGif, setShowGif] = useState(false);
  const [gifQuery, setGifQuery] = useState("");
  const [gifResults, setGifResults] = useState<GifItem[]>([]);
  const [gifLoading, setGifLoading] = useState(false);
  const [gifFavsOpen, setGifFavsOpen] = useState(false);
  // A search always shows results, so /giphy <query> works with favorites open.
  const showingGifFavs = gifFavsOpen && !gifQuery;
  const gifList: (GifFav & { title?: string })[] = showingGifFavs ? gifFavs : gifResults;
  const [showShare, setShowShare] = useState(false);
  const [sharePlaylists, setSharePlaylists] = useState<SharePlaylist[]>([]);
  const [shareRecent, setShareRecent] = useState<Track[]>([]);
  const [shareLoaded, setShareLoaded] = useState(false);
  const [searchQ, setSearchQ] = useState("");
  const [searchResults, setSearchResults] = useState<
    (ChatMessage & { display?: string | null })[] | null
  >(null);
  const [searching, setSearching] = useState(false);
  // Paging cursor for the current search, the room it covered, and why it failed.
  const [searchNext, setSearchNext] = useState<number | null>(null);
  const [searchScope, setSearchScope] = useState("all");
  const [searchError, setSearchError] = useState("");
  const [jumpTo, setJumpTo] = useState<number | null>(null);
  const [jumpHighlightId, setJumpHighlightId] = useState<number | null>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  const findMessageEl = useCallback(
    (id: number) => scrollRef.current?.querySelector<HTMLElement>(`#msg-${id}`) ?? null,
    [],
  );
  const lastMsgIdRef = useRef<number | null>(null);
  /** Whether the view was pinned to the bottom as of the last scroll event.
   * Recorded here rather than measured in the autoscroll effect because by the
   * time that effect runs the new message is already in the DOM and the
   * distance from the bottom has already grown — the answer would always be
   * "no". Starts true: a freshly opened conversation opens at the bottom. */
  const atBottomRef = useRef(true);
  const [showJumpToBottom, setShowJumpToBottom] = useState(false);
  const [missedCount, setMissedCount] = useState(0);
  const loadingOlderRef = useRef(false);
  const prevScrollHeightRef = useRef<number | null>(null);
  const [hasMoreOlder, setHasMoreOlder] = useState(true);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const closeCasinoHelp = useCallback(() => setCasinoHelpOpen(false), []);
  const liveSockRef = useRef<LiveSocket | null>(null);
  const lastTypingPingRef = useRef(0);
  const [typingUsers, setTypingUsers] = useState<
    { id: string; username: string }[]
  >([]);
  const typingTimeoutsRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(
    new Map(),
  );

  // Auto-grow the composer with its content, capped at ~5 lines (max-h-32 = 128px).
  // Where the browser can size the field itself (the class on the textarea),
  // this must not run: writing then reading the height forces a layout of the
  // whole chat on every keystroke, and an inline height would override CSS.
  useEffect(() => {
    const el = inputRef.current;
    if (!el || CSS.supports("field-sizing", "content")) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 128)}px`;
  }, [input]);

  // Re-measure once the real webfonts swap in — otherwise a measurement taken
  // against the fallback font's metrics gets locked into the inline height
  // and never shrinks back down until the user types.
  useEffect(() => {
    if (!("fonts" in document) || CSS.supports("field-sizing", "content")) return;
    document.fonts.ready.then(() => {
      const el = inputRef.current;
      if (!el) return;
      el.style.height = "auto";
      el.style.height = `${Math.min(el.scrollHeight, 128)}px`;
    });
  }, []);

  // Memoised: it is a dependency of effects that tear down and re-register on
  // change, and a fresh object every render made them run on every render.
  const target = useMemo<Target | null>(
    () => (active ? { type: "channel", key: active } : null),
    [active],
  );
  const base = target ? `/api/chat/channels/${target.key}` : null;
  const activeChannel = channels.find((c) => c.name === active) ?? null;

  // A notification click while the page is already open changes ?room=.
  // Adjusted during render rather than in an effect so the old channel never
  // paints first.
  const roomParam = searchParams.get("room");
  const [seenRoomParam, setSeenRoomParam] = useState<string | null>(() => searchParams.get("room"));
  if (
    roomParam &&
    roomParam !== seenRoomParam &&
    channels.some((c) => c.name === roomParam && c.kind !== "voice")
  ) {
    setSeenRoomParam(roomParam);
    setActive(roomParam);
  }

  // Aggregate unread counts per section for the tab badges.
  const channelUnreadTotal = Object.entries(unread).reduce(
    (sum, [k, v]) => (k.startsWith("ch:") ? sum + v : sum),
    0,
  );
  const canPostHere = activeChannel?.canPost !== false;

  /** Resolve a replied-to message from the loaded window (for the preview). */
  const byId = useMemo(() => {
    const m = new Map<number, ChatMessage>();
    for (const msg of messages) m.set(msg.id, msg);
    return m;
  }, [messages]);

  // Messages from users you've blocked are collapsed rather than dropped:
  // consecutive hidden messages fold into one "N messages hidden — click to
  // reveal" placeholder. Revealing adds their ids to revealedBlocked, so they
  // render normally from then on. `prev` carries the previous *shown* message
  // so grouping doesn't span a placeholder.
  type MsgRenderItem =
    | { kind: "msg"; m: ChatMessage; prev: ChatMessage | undefined }
    | { kind: "hidden"; ids: number[] };
  const renderItems = useMemo<MsgRenderItem[]>(() => {
    if (blockedIds.size === 0)
      return messages.map((m, i) => ({
        kind: "msg" as const,
        m,
        prev: messages[i - 1],
      }));
    const items: MsgRenderItem[] = [];
    let hiddenRun: number[] = [];
    let prev: ChatMessage | undefined;
    for (const m of messages) {
      const hidden =
        !!m.fromUserId &&
        blockedIds.has(m.fromUserId) &&
        !revealedBlocked.has(m.id);
      if (hidden) {
        hiddenRun.push(m.id);
        continue;
      }
      if (hiddenRun.length) {
        items.push({ kind: "hidden", ids: hiddenRun });
        hiddenRun = [];
        prev = undefined; // a placeholder breaks the grouping run
      }
      items.push({ kind: "msg", m, prev });
      prev = m;
    }
    if (hiddenRun.length) items.push({ kind: "hidden", ids: hiddenRun });
    return items;
  }, [messages, blockedIds, revealedBlocked]);

  const usernameSet = useMemo(
    () => new Set(members.map((m) => m.username)),
    [members],
  );

  /**
   * Does a message ping the current user? Only a by-name mention counts —
   * @everyone/@here are deliberately excluded, since anyone can type them and
   * the client can't tell whether the sender actually holds MENTION_EVERYONE.
   * The real @everyone ping arrives as a server-sent `mention` event instead.
   */
  const mentionsMe = useCallback(
    (content: string) => {
      if (!me) return false;
      return new RegExp(`@${me.username}(?![A-Za-z0-9_])`).test(content);
    },
    [me],
  );

  // Forced sign-out (a dead token, or a kick / deletion / password reset).
  // Push goes first or this browser keeps the account's mention pushes; the
  // event is how the shell drops its own copy of the token and its staff UI.
  const signOutHere = useCallback(() => {
    void unsubscribePush();
    clearSessionToken();
    window.dispatchEvent(new Event("cherri:session"));
    navigate("/login?next=/chat", { replace: true });
  }, [navigate]);

  // --- bootstrap: current user + channels --------------------------------
  useEffect(() => {
    if (!token) return;
    (async () => {
      try {
        // One round trip instead of four in a row: none of these needs
        // another's result. The optional ones resolve to null so losing one
        // cannot fail the whole bootstrap.
        const get = (path: string) => fetch(path, { headers: authHeaders });
        const opt = (path: string) => get(path).catch(() => null);
        // Who I am and what I may do come from the copy the shell shares, so
        // a chat tab opened after the shell loaded does not ask again.
        const [meUser, perms, ...all] = await Promise.all([
          getMe(),
          getMyPermissions().catch(() => null),
          get("/api/chat/channels"),
          get("/api/friends"),
          get("/api/blocks"),
          opt("/api/me/chat-status"),
          opt("/api/chat/categories"),
          opt("/api/roles/colors"),
          opt("/api/roles/top"),
          opt("/api/members"),
        ]);
        const [chRes, frRes, blkRes, statusRes, catRes, colorRes, topRes, memRes] = all;
        // Every one of them answers 401 for the same reason (a dead token),
        // and whichever says so must stop the rest from being applied.
        if (!meUser || all.some((r) => r?.status === 401)) {
          signOutHere();
          return;
        }
        setMe(meUser as Me);
        // Ban-status probe. If banned, we still let the rest of the load
        // proceed so that lifting the ban later on the same page reveals
        // everything without a refresh.
        Promise.resolve(statusRes?.ok ? statusRes.json() : null)
          .then((s) => {
            if (s?.banned)
              setChatBan({
                banned: true,
                reason: s.reason ?? null,
                until: s.until ?? null,
                appealable: s.appealable !== false,
              });
          })
          .catch(() => {});
        if (chRes.ok) {
          const list: ChatChannel[] = await chRes.json();
          setChannels(list);
          // A notification click lands on /chat?room=x.
          const wanted = initialRoomRef.current;
          const requested =
            wanted && list.some((c) => c.name === wanted && c.kind !== "voice") ? wanted : null;
          // Leaving chat unmounts it, so without this every return lands on
          // the first channel. Checked against the list in case it was deleted.
          const last = localStorage.getItem("chat_last_channel");
          const remembered =
            last && list.some((c) => c.name === last && c.kind !== "voice") ? last : null;
          // A new account or device reads the rules once (landing stores it as
          // the last channel); with no rules channel it falls through.
          const rules = list.find((c) => c.name.toLowerCase() === "rules" && c.kind !== "voice");
          setActive(
            (cur) =>
              requested ??
              cur ??
              remembered ??
              rules?.name ??
              list.find((c) => c.kind !== "voice")?.name ??
              null,
          );
        }
        Promise.resolve(catRes?.ok ? catRes.json() : [])
          .then(setCategories)
          .catch(() => {});
        if (frRes.ok) {
          const data = await frRes.json();
          setFriends(data.friends ?? []);
          setIncoming(data.incoming ?? []);
          setOutgoing(data.outgoing ?? []);
        }
        if (blkRes.ok) {
          const data = await blkRes.json();
          setBlocked(data.blocked ?? []);
        }
        try {
          if (perms) {
            setMyPerms(perms.permissions ?? 0);
            setMediaRevoked(!!perms.mediaRevoked);
          }
          if (colorRes?.ok) setRoleColors(await colorRes.json());
          if (topRes?.ok) setTopRoles(await topRes.json());
        } catch {
          /* roles optional */
        }
        try {
          if (memRes?.ok) {
            const list: Member[] = await memRes.json();
            setMembers((prev) => mergeMembers(prev, list));
            membersRef.current = list;
            // Deliberately not seeding `online` from this list: it is a
            // cached snapshot and would clobber presence that already
            // arrived. The /api/presence fetch below owns that state.
          }
        } catch {
          /* members optional */
        }
      } catch {
        setError("Couldn't reach the chat server.");
      }
    })();
  }, [token, authHeaders, signOutHere]);

  // --- idle "who's in voice" preview for the sidebar (Discord-style) -----
  // Polled rather than pushed: only the voice channels' member lists change,
  // and only while you're not actually connected (live participants come
  // straight from the LiveKit room instead once you've joined).
  // The page root: its offsetParent is null while this shell tab is hidden.
  const chatRootRef = useRef<HTMLDivElement>(null);
  // Whether this page is on screen. Behind another shell tab it is
  // display:none in a document that is still visible and focused, so
  // document.hasFocus() alone called a room nobody could see "being viewed".
  // The ref is for the socket handlers, the state for effects.
  const chatShownRef = useRef(true);
  const [chatShown, setChatShown] = useState(true);

  // Stream frames go through a hold. While this page is off screen each one
  // used to be a setMessages, a pass over the whole list and an author lookup
  // for a page nobody could see; held, they land as one update on return.
  const applyFrames = useCallback((frames: object[]) => {
    const polls = new Set<string>();
    const rest: object[] = [];
    for (const frame of frames) {
      if (frameKind(frame) === "poll") {
        const id = String((frame as { pollId: unknown }).pollId);
        notePollFrame(id, frame);
        polls.add(id);
      } else rest.push(frame);
    }
    if (polls.size)
      setPollRefresh((prev) => {
        const next = { ...prev };
        for (const id of polls) next[id] = (next[id] ?? 0) + 1;
        return next;
      });
    if (rest.length) setMessages((prev) => rest.reduce(applyStreamFrame<ChatMessage>, prev));
  }, []);
  const [frameHold] = useState(() => createFrameHold(applyFrames));

  // The root is not rendered behind the ban screen, so it has to be observed
  // again once the ban is lifted.
  const chatBanned = !!chatBan?.banned;
  useEffect(
    () =>
      watchShown(chatRootRef, (shown) => {
        chatShownRef.current = shown;
        setChatShown(shown);
        // Told here and not from an effect on the state above, so what was
        // held is applied before any frame that arrives after this callback.
        frameHold.setShown(shown);
      }),
    [chatBanned, frameHold],
  );
  useEffect(() => {
    if (!token || !channels.some((c) => c.kind === "voice")) return;
    let cancelled = false;
    const load = () => {
      fetch("/api/voice/rooms", { headers: authHeaders })
        .then((r) => (r.ok ? r.json() : null))
        .then((d: { rooms?: { name: string; participants: { userId: string; username: string; pfp: string; serverMuted?: boolean }[] }[] } | null) => {
          if (cancelled || !d?.rooms) return;
          const next: Record<string, { userId: string; username: string; pfp: string; serverMuted?: boolean }[]> = {};
          for (const r of d.rooms) next[r.name] = r.participants;
          setVoiceRooms((prev) => (sameVoiceRooms(prev, next) ? prev : next));
        })
        .catch(() => {});
    };
    // Pushes cover the live edge; the slow poll only heals a missed event.
    const stop = pollWhileShown(chatRootRef, load, 60_000, true);
    return () => {
      cancelled = true;
      stop();
    };
  }, [token, authHeaders, channels, voiceRoomsTick]);

  // Names/avatars/badges for ids the page does not know yet, 200 per call.
  // Message authors already carry a snapshot of these in the row; this is the
  // freshness overlay (display name, current avatar and badges), fetched only
  // for the authors actually on screen instead of for every account.
  const requestedMeta = useRef<Set<string>>(new Set());
  const fetchBrief = useCallback(
    async (ids: string[]): Promise<{ list: Member[]; failed: string[] }> => {
      const out: Member[] = [];
      const failed: string[] = [];
      for (let i = 0; i < ids.length; i += 200) {
        const chunk = ids.slice(i, i + 200);
        try {
          const res = await fetch(`/api/members/brief?ids=${encodeURIComponent(chunk.join(","))}`, {
            headers: authHeaders,
          });
          if (!res.ok) {
            failed.push(...chunk);
            continue;
          }
          const data = (await res.json()) as { users?: Omit<Member, "online">[] };
          for (const u of data.users ?? []) out.push({ ...u, online: true });
        } catch {
          failed.push(...chunk);
        }
      }
      return { list: out, failed };
    },
    [authHeaders],
  );
  const hydrateUserMeta = useCallback(
    (authorIds: string[]) => {
      if (!token) return;
      const ids = [...new Set(authorIds)].filter((id) => id && !requestedMeta.current.has(id));
      if (!ids.length) return;
      for (const id of ids) requestedMeta.current.add(id);
      // The member list (presence rows are merged into it) holds the very row
      // /api/members/brief would send, so only ids it lacks are worth a request.
      const held = new Map(membersRef.current.map((m) => [m.id, m]));
      const have = ids.flatMap((id) => held.get(id) ?? []);
      const missing = ids.filter((id) => !held.has(id));
      if (have.length)
        setUserMeta((prev) => {
          // Never over an entry that is already there: it came from a
          // user_meta push, which is newer than any member row.
          const fresh = have.filter((u) => !prev[u.id]);
          if (!fresh.length) return prev;
          const next = { ...prev };
          for (const u of fresh)
            next[u.id] = { badges: u.badges, avatarUrl: u.pfp, display: u.display, username: u.username, v: 0 };
          return next;
        });
      if (!missing.length) return;
      void fetchBrief(missing).then(({ list, failed }) => {
        // Only a failed request is retried (on the next message change). An
        // id the server simply didn't return is a deleted account and stays
        // marked, or every new message would re-ask for it.
        for (const id of failed) requestedMeta.current.delete(id);
        if (!list.length) return;
        setUserMeta((prev) => {
          const next = { ...prev };
          for (const u of list)
            next[u.id] = {
              badges: u.badges,
              avatarUrl: u.pfp,
              display: u.display,
              username: u.username,
              v: prev[u.id]?.v ?? 0,
            };
          return next;
        });
      });
    },
    [token, fetchBrief],
  );
  // Someone came online whom the member list has never seen: add just them.
  const addMembersBrief = useCallback(
    (ids: string[]) => {
      void fetchBrief(ids).then(({ list }) => {
        if (!list.length) return;
        setMembers((prev) => addNewMembers(prev, list));
      });
    },
    [fetchBrief],
  );


  // --- load history when target changes ----------------------------------
  // The first page's request, resolving to its newest id (0 when it brought
  // nothing). The stream usually opens while this is still in flight, and its
  // gap-fill then saw an empty list and downloaded the same page again.
  const historyLoadRef = useRef<Promise<number> | null>(null);
  useEffect(() => {
    if (!base || !token) return;
    let cancelled = false;
    setMessages([]);
    setEditingId(null);
    lastMsgIdRef.current = null;
    // A different conversation opens pinned to its newest message, so the
    // "they scrolled up" state must not carry across from the previous one.
    atBottomRef.current = true;
    setShowJumpToBottom(false);
    setMissedCount(0);
    setHasMoreOlder(true);
    historyLoadRef.current = (async () => {
      try {
        const res = await fetch(`${base}/messages`, { headers: authHeaders });
        if (res.ok && !cancelled) {
          const rows: ChatMessage[] = await res.json();
          const pending = target ? filteredByRoomRef.current.get(target.key) : undefined;
          const last = rows.length ? rows[rows.length - 1].id : 0;
          if (pending?.length) {
            filteredByRoomRef.current.delete(target!.key);
            pending.forEach((n, i) => {
              n.id = last + 0.5 + i / 10_000;
            });
            setMessages([...rows, ...pending]);
          } else setMessages(rows);
          if (rows.length < 50) setHasMoreOlder(false);
          return last;
        }
      } catch {
        /* ignore — SSE will still fill in */
      }
      return 0;
    })();
    return () => {
      cancelled = true;
    };
  }, [base, token, authHeaders, target]);

  // Every way a message reaches the list (history, live, reconnect gap-fill,
  // older pages, jump-to, our own sends) goes through `messages`, so authors
  // and reactors are hydrated here. Hydrating authors from the first history
  // page only left anyone who first appeared any other way showing their
  // @handle. hydrateUserMeta only fetches ids it has not asked for yet.
  useEffect(() => {
    hydrateUserMeta(
      messages.flatMap((m) => [
        m.fromUserId,
        ...(m.reactions?.flatMap((g) => g.userIds) ?? []),
      ]),
    );
  }, [messages, hydrateUserMeta]);

  // --- jump to a message found via search ---------------------------------
  useEffect(() => {
    if (jumpTo == null || !base) return;
    let cancelled = false;
    (async () => {
      if (!messagesRef.current.some((m) => m.id === jumpTo)) {
        try {
          const res = await fetch(`${base}/messages?before=${jumpTo + 1}&limit=50`, {
            headers: authHeaders,
          });
          if (res.ok && !cancelled) {
            const rows: ChatMessage[] = await res.json();
            setMessages((prev) => {
              const seen = new Set(prev.map((m) => m.id));
              const merged = [...rows.filter((m) => !seen.has(m.id)), ...prev];
              merged.sort((a, b) => a.id - b.id);
              return merged;
            });
          }
        } catch {
          /* ignore */
        }
      }
      if (cancelled) return;
      // The merged rows commit on a later frame than this callback; keep
      // looking for a few frames rather than scrolling before it exists.
      let tries = 0;
      const seek = () => {
        const el = findMessageEl(jumpTo);
        if (el) el.scrollIntoView({ block: "center", behavior: "smooth" });
        else if (++tries < 10) requestAnimationFrame(seek);
      };
      requestAnimationFrame(seek);
      setJumpHighlightId(jumpTo);
      setJumpTo(null);
      setTimeout(() => {
        setJumpHighlightId((id) => (id === jumpTo ? null : id));
      }, 2000);
    })();
    return () => {
      cancelled = true;
    };
  }, [jumpTo, base, authHeaders]);

  // --- live stream (WebSocket) -------------------------------------------
  useEffect(() => {
    setTypingUsers([]);
    for (const t of typingTimeoutsRef.current.values()) clearTimeout(t);
    typingTimeoutsRef.current.clear();
    // Whatever is still held belongs to the room being left.
    frameHold.clear();
    if (!base || !token) {
      liveSockRef.current = null;
      return;
    }
    let stale = false;
    const sock = openLiveSocket(
      `${base}/stream?token=${encodeURIComponent(token)}`,
      {
        // On every (re)connect, reconcile messages posted during the gap
        // between the history fetch and the socket attaching — and any missed
        // while disconnected. Dedup + sort makes this idempotent.
        onOpen: async () => {
          // Held frames go in first, off screen or not. The rows fetched
          // below describe a later moment; a held edit or delete applied
          // after them would undo what they say, and held rows appended
          // after a fresh newest page would sit below it out of order.
          frameHold.flush();
          // Its id rather than messagesRef: that mirror only catches up a
          // render after the page lands.
          const loaded = (await historyLoadRef.current) ?? 0;
          // The room changed while we waited; these rows belong to the old one.
          if (stale) return;
          const known = messagesRef.current;
          const lastId = known.reduce((max, m) => (m.id > max ? m.id : max), loaded);
          const page = (query: string): Promise<ChatMessage[]> =>
            fetch(`${base}/messages${query}`, { headers: authHeaders })
              .then((r) => (r.ok ? r.json() : []))
              .then((rows) => (Array.isArray(rows) ? rows : []));
          (lastId
            ? fetchRowsAfter((after, limit) => page(`?after=${after}&limit=${limit}`), lastId)
            : page("").then((rows) => ({ rows, complete: true }))
          )
            .then(async ({ rows, complete }) => {
              if (!complete) {
                // More was missed than is worth filling, and merging part of
                // it would leave the hole just before the live edge. Start
                // over from the newest page; scrolling up loads the rest.
                const latest = await page("");
                if (stale || latest.length === 0) return;
                const newest = latest[latest.length - 1].id;
                setHasMoreOlder(true);
                // Anything that arrived live after that page was read stays.
                setMessages((prev) => latest.concat(prev.filter((m) => m.id > newest)));
                return;
              }
              if (stale || rows.length === 0) return;
              setMessages((prev) => {
                const seen = new Set(prev.map((m) => m.id));
                const merged = prev.concat(rows.filter((m) => !seen.has(m.id)));
                if (merged.length === prev.length) return prev;
                merged.sort((a, b) => a.id - b.id);
                return merged;
              });
            })
            .catch(() => {});
        },
        onMessage: (raw) => {
          // A socket being closed can still deliver what was already on the
          // wire, and by then the held frames are the next room's.
          if (stale) return;
          const data = raw as ChatMessage & {
            type?: string;
            messageId?: number;
            reactions?: ReactionGroup[];
            userId?: string;
            username?: string;
          };
          if (data?.type === "typing") {
            // Off screen a name is a render nobody sees, and it would have
            // expired before they look.
            if (!chatShownRef.current) return;
            // One typer per frame, or the batched frame naming everyone.
            const typers = typersIn(data, me?.id);
            if (!typers.length) return;
            setTypingUsers((prev) => {
              const fresh = typers.filter((t) => !prev.some((u) => u.id === t.id));
              return fresh.length ? [...prev, ...fresh] : prev;
            });
            // Each name still expires on its own, 3 s after the last frame
            // that carried it; the server's batching is tuned to that.
            for (const { id: userId } of typers) {
              const existing = typingTimeoutsRef.current.get(userId);
              if (existing) clearTimeout(existing);
              typingTimeoutsRef.current.set(
                userId,
                setTimeout(() => {
                  typingTimeoutsRef.current.delete(userId);
                  setTypingUsers((prev) => prev.filter((u) => u.id !== userId));
                }, 3000),
              );
            }
            return;
          }
          // Applied now, or held until the page is back on screen.
          frameHold.take(data);
          // Casino cards grow in place, and autoscroll only fires for a new
          // message id, so a growing card would push the bottom away.
          if (data?.type === "casino" && atBottomRef.current)
            requestAnimationFrame(() => {
              const el = scrollRef.current;
              if (el && atBottomRef.current) el.scrollTop = el.scrollHeight;
            });
        },
      },
    );
    liveSockRef.current = sock;
    return () => {
      stale = true;
      sock.close();
      if (liveSockRef.current === sock) liveSockRef.current = null;
    };
  }, [base, token, authHeaders, frameHold]);

  const refreshFriends = useCallback(async () => {
    try {
      const [res, blkRes] = await Promise.all([
        fetch("/api/friends", { headers: authHeaders }),
        fetch("/api/blocks", { headers: authHeaders }),
      ]);
      if (res.ok) {
        const data = await res.json();
        setFriends(data.friends ?? []);
        setIncoming(data.incoming ?? []);
        setOutgoing(data.outgoing ?? []);
      }
      if (blkRes.ok) {
        const data = await blkRes.json();
        setBlocked(data.blocked ?? []);
      }
    } catch {
      /* ignore */
    }
  }, [authHeaders]);

  // Block a user by username or id: hits the API, then reconciles every local
  // list (friends/incoming/outgoing drop them, blocked gains them) so the UI
  // updates without waiting for a refetch.
  const blockUser = useCallback(
    async (opts: { username?: string; userId?: string; name?: string }) => {
      const label = opts.name || opts.username || "this user";
      const ok = await confirmDialog({
        title: `Block ${label}?`,
        message:
          "They won't be able to message you, you'll stop seeing their messages, and you'll be removed as friends.",
        confirmText: "Block",
        danger: true,
      });
      if (!ok) return false;
      const res = await postBlock(
        opts.userId ? { userId: opts.userId } : { username: opts.username ?? "" },
      );
      if (!res.ok) {
        setError(res.error);
        return false;
      }
      if (opts.userId) {
        setFriends((prev) => prev.filter((f) => f.user.id !== opts.userId));
        setOutgoing((prev) => prev.filter((f) => f.user.id !== opts.userId));
        setIncoming((prev) => prev.filter((f) => f.user.id !== opts.userId));
      }
      refreshFriends();
      return true;
    },
    [refreshFriends],
  );

  const unblockUser = useCallback(
    async (userId: string) => {
      setBlocked((prev) => prev.filter((b) => b.user.id !== userId));
      try {
        const res = await fetch("/api/blocks/remove", {
          method: "POST",
          headers: { ...authHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({ userId }),
        });
        if (!res.ok) throw new Error("failed");
      } catch {
        setError("Couldn't unblock that user.");
        refreshFriends();
      }
    },
    [authHeaders, refreshFriends],
  );

  // Add a friend straight from the Friends tab by typing a username.
  const addFriendByName = useCallback(async () => {
    const username = friendQuery.trim().replace(/^@/, "");
    if (!username) return;
    setFriendAddState("…");
    try {
      const res = await fetch("/api/friends/request", {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ username }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setFriendAddState("Request sent");
        setFriendQuery("");
        refreshFriends();
      } else {
        setFriendAddState(data.error || "Failed");
      }
    } catch {
      setFriendAddState("Failed");
    }
  }, [friendQuery, authHeaders, refreshFriends]);

  // current room stream key for the notify handler to skip pinging what you're
  // already looking at
  const activeRoomRef = useRef<string | null>(null);
  useEffect(() => {
    activeRoomRef.current = base ? target?.key ?? null : null;
    // No room at all while this page is off screen, so a ping for it still
    // raises a notification.
    setActiveChatRoom(chatShown ? activeRoomRef.current : null);
    return () => setActiveChatRoom(null);
  }, [base, target, chatShown]);

  // Clear the unread count for whatever target you're currently viewing.
  // Also on coming back on screen: the room gathered them while hidden.
  useEffect(() => {
    if (!target || !chatShown) return;
    const key = `ch:${target.key}`;
    setUnread((u) => (u[key] ? { ...u, [key]: 0 } : u));
    setActivity((s) => {
      if (!s.has(key)) return s;
      const n = new Set(s);
      n.delete(key);
      return n;
    });
  }, [target, chatShown]);

  // --- presence resync ----------------------------------------------------
  // The notify socket fetches a full snapshot every time it opens and the
  // server sends deltas (or a resync hint) after that, so a missed event only
  // lasts until the next reconnect. The 30s poll that used to back this up
  // was, at a thousand tabs, thirty requests a second for a list that had
  // not changed.
  // The mount fetches stay because a network that blocks WebSockets never
  // reaches onOpen. Where the socket does open it is within a second or so of
  // them, and asking for the member list again then is pure repetition. The
  // presence snapshot is asked for again regardless: a change between the
  // mount snapshot and the sub frame reaches nobody, and it is a small cached
  // string on the server.
  const mountSyncAtRef = useRef(0);
  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    mountSyncAtRef.current = Date.now();
    fetch("/api/presence", { headers: authHeaders })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled && d?.online) {
          setOnline((prev) => keepSet(prev, new Set<string>(d.online)));
          setIdle((prev) => keepSet(prev, new Set<string>(d.idle ?? [])));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [token, authHeaders]);

  const refreshMembers = useCallback(() => {
    if (!token) return;
    fetch("/api/members", { headers: authHeaders })
      .then((r) => (r.ok ? r.json() : null))
      .then((list: Member[] | null) => {
        if (Array.isArray(list)) setMembers((prev) => mergeMembers(prev, list));
      })
      .catch(() => {});
  }, [token, authHeaders]);

  useEffect(() => {
    if (!token) return;
    return pollWhileShown(chatRootRef, refreshMembers, 300_000);
  }, [token, refreshMembers]);

  // --- per-user notification stream (friend requests / mentions) ---
  useEffect(() => {
    if (!token) return;
    // The socket is the one the shell's reporter already holds (or ours alone
    // on a page without it), so a frame for this user arrives and is parsed
    // once, not once per listener.
    const sock = subscribeNotify(
      token,
      {
        // Deltas are opt-in on the server (only this page renders who is
        // online). The bus sends the sub frame on every open, before onOpen,
        // and the unsub frame when the last chat tab leaves.
        presence: true,
        // On (re)connect, resync the online list in case presence events were
        // missed while the notify stream was down.
        onOpen: () => {
          fetch("/api/presence", { headers: authHeaders })
            .then((r) => (r.ok ? r.json() : null))
            .then((d) => {
              if (d?.online) {
                setOnline((prev) => keepSet(prev, new Set<string>(d.online)));
                setIdle((prev) => keepSet(prev, new Set<string>(d.idle ?? [])));
              }
            })
            .catch(() => {});
          if (Date.now() - mountSyncAtRef.current >= 3000) refreshMembers();
        },
        onFrame: (raw) => {
          const data = raw as {
            type?: string;
            conversationId?: string;
            room?: string;
            online?: string[];
            joined?: string[];
            left?: string[];
            idle?: string[];
            active?: string[];
            userId?: string;
            avatarUrl?: string;
            badges?: BadgeEntry[];
            reason?: string | null;
            // Sent with chat_banned; null for a permanent ban.
            until?: string | null;
            // Sent with chat_banned; false when the moderator ruled out an appeal.
            appealable?: boolean;
            // Sent with muted when CherriBot set it, which the member can appeal.
            automatic?: boolean;
            revoked?: boolean;
            // Sent with warned: active infractions, and the personal slowmode
            // that count has put the user on (0 for none).
            count?: number;
            slowmodeSeconds?: number;
            // Sent with filtered_message: the original text, the word it hit
            // and what the filter did about it.
            from?: { id?: string; username?: string };
            content?: string;
            word?: string;
            action?: string;
            at?: string;
          };
          if (data?.type === "warned") {
            confirmDialog({
              title: "You've received a warning",
              message: [
                data.reason || "No reason given.",
                (data.count ?? 0) > 1 ? `That's ${data.count} active infractions.` : "",
                (data.slowmodeSeconds ?? 0) > 0
                  ? `For now you can send one message every ${data.slowmodeSeconds}s.`
                  : "",
              ]
                .filter(Boolean)
                .join(" "),
              confirmText: "OK",
              cancelText: null,
            });
            return;
          } else if (data?.type === "muted") {
            flash(
              `You've been timed out${data.reason ? `: ${data.reason}` : "."}${data.automatic ? ". You can appeal it from Account standing on your profile." : ""}`,
            );
            // The server refuses a voice join while timed out; this drops a
            // call already in progress.
            void leaveVoice();
            return;
          } else if (data?.type === "chat_banned") {
            void leaveVoice();
            setChatBan({
              banned: true,
              reason: (data.reason as string | null | undefined) ?? null,
              until: (data.until as string | null | undefined) ?? null,
              appealable: data.appealable !== false,
            });
            return;
          } else if (data?.type === "media_revoked") {
            // The shared permissions answer carries this flag; left cached,
            // the next chat tab to open would read the old one. Once per
            // frame: the shell's reporter drops it for this push as well.
            refreshMeFor(raw);
            setMediaRevoked(!!data.revoked);
            flash(data.revoked ? "Staff turned off images and GIFs for you." : "You can send images and GIFs again.");
            return;
          } else if (
            data?.type === "kicked" ||
            data?.type === "terminated" ||
            data?.type === "password_reset"
          ) {
            signOutHere();
            return;
          } else if (
            data?.type === "username_reset" ||
            data?.type === "display_reset" ||
            data?.type === "pfp_reset" ||
            data?.type === "banner_reset" ||
            data?.type === "bio_reset"
          ) {
            // Dropped for the shell and the other pages too: their copy holds
            // the name or picture staff just reset. The shell's reporter
            // does the same for this frame, and the refetch below is shared
            // with the one that refresh already started.
            refreshMeFor(raw);
            getMe()
              .then((user) => {
                if (user) setMe(user as Me);
              })
              .catch(() => {});
            return;
          }
          if (data?.type === "user_meta" && data.userId) {
            // Same event covers an equip or username-style change; that data
            // lives in the equipped cache rather than userMeta.
            const changed = (data as { username?: string }).username;
            const equipped = (data as { equipped?: EquippedMap }).equipped;
            if (changed && equipped) setEquipped(changed, equipped);
            else if (changed) invalidateEquipped(changed);
            // Putting on or taking off a tag can show or hide a channel kept
            // for its wearers, so my own change refetches the list.
            getMe()
              .then(async (mine) => {
                if (mine?.id !== data.userId) return;
                const list = await fetch("/api/chat/channels", { headers: authHeaders });
                if (list.ok) setChannels(await list.json());
              })
              .catch(() => {});
            setUserMeta((prev) => ({
              ...prev,
              [data.userId as string]: {
                badges: data.badges ?? [],
                avatarUrl: data.avatarUrl ?? "",
                // Older servers don't send display on this event; keep whatever
                // /api/users/list gave us rather than blanking the name. A sent
                // null is a cleared name, which `??` would have kept.
                display:
                  "display" in data
                    ? (data as { display?: string }).display
                    : prev[data.userId as string]?.display,
                username: changed ?? prev[data.userId as string]?.username,
                v: (prev[data.userId as string]?.v ?? 0) + 1,
              },
            }));
          } else if (data?.type === "mention") {
            const viewingThis =
              data.room === activeRoomRef.current && chatShownRef.current && document.hasFocus();
            if (!viewingThis) {
              playPing();
              setUnread((u) => ({
                ...u,
                [`ch:${data.room}`]: (u[`ch:${data.room}`] ?? 0) + 1,
              }));
            }
          } else if (data?.type === "channel_activity") {
            const key = `ch:${data.room}`;
            const viewing =
              data.room === activeRoomRef.current && chatShownRef.current && document.hasFocus();
            if (!viewing)
              setActivity((s) => (s.has(key) ? s : new Set(s).add(key)));
          } else if (data?.type === "friend_request") {
            playPing();
            refreshFriends();
          } else if (data?.type === "friend_removed") {
            // No ping — being unfriended shouldn't announce itself.
            refreshFriends();
          } else if (data?.type === "presence") {
            setOnline((prev) => keepSet(prev, new Set<string>(data.online ?? [])));
          } else if (data?.type === "presence_delta") {
            const joined: string[] = (data.joined ?? []).map(String);
            setOnline((current) => {
              const next = new Set(current);
              for (const id of joined) next.add(id);
              for (const id of data.left ?? []) next.delete(String(id));
              return keepSet(current, next);
            });
            if (data.idle?.length || data.active?.length) {
              setIdle((current) => {
                const next = new Set(current);
                for (const id of data.idle ?? []) next.add(String(id));
                for (const id of data.active ?? []) next.delete(String(id));
                return keepSet(current, next);
              });
            }
            // Current servers send the newcomers' rows with the delta; asking
            // /api/members/brief is only for an older one (every chat tab asked at once).
            const users = (data as { users?: Omit<Member, "online">[] }).users;
            if (Array.isArray(users)) {
              if (users.length) {
                setMembers((prev) => addNewMembers(prev, users.map((u) => ({ ...u, online: true }))));
              }
            } else {
              const unknown = joined.filter((id) => !membersRef.current.some((m) => m.id === id));
              if (unknown.length) addMembersBrief(unknown);
            }
          } else if (data?.type === "voice_rooms_changed") {
            // Rooms everyone may see carry their roster; only a name-only room
            // this tab lists (or an older server's bare nudge) needs a refetch.
            const rooms = (data as { rooms?: { name: string; participants?: VoiceRoomMember[] }[] }).rooms;
            if (rooms) setVoiceRooms((prev) => withVoiceRosters(prev, rooms));
            if (!rooms || rooms.some((r) => !r.participants && Object.hasOwn(voiceRoomsRef.current, r.name))) {
              // Spread the refetch so a busy room doesn't make every open tab
              // hit /api/voice/rooms in the same instant.
              window.setTimeout(
                () => setVoiceRoomsTick((t) => t + 1),
                Math.random() * 1500,
              );
            }
          } else if (data?.type === "presence_resync") {
            // More people changed state at once than a delta is worth (a
            // server restart); pull the snapshot instead.
            fetch("/api/presence", { headers: authHeaders })
              .then((r) => (r.ok ? r.json() : null))
              .then((d) => {
                if (d?.online) {
                  setOnline((prev) => keepSet(prev, new Set<string>(d.online)));
                  setIdle((prev) => keepSet(prev, new Set<string>(d.idle ?? [])));
                }
              })
              .catch(() => {});
          } else if (data?.type === "filtered_message") {
            const room = String(data.room ?? "");
            const notice: ChatMessage = {
              // Sits just after the newest real row, and stays a fraction so
              // no history query ever treats it as a real id.
              id:
                Math.max(0, ...messagesRef.current.map((m) => m.id)) +
                0.5 +
                (filteredSeqRef.current++ % 1000) / 10_000,
              fromUserId: String(data.from?.id ?? ""),
              username: String(data.from?.username ?? "someone"),
              avatarUrl: "",
              content: String(data.content ?? ""),
              badges: "[]",
              sentAt: String(data.at ?? new Date().toISOString()),
              room,
              replyToId: null,
              filtered: {
                word: String(data.word ?? ""),
                action:
                  data.action === "censor" || data.action === "flag" ? data.action : "block",
              },
            };
            // Through the same door as stream frames, so off screen it
            // waits its turn among the held rows instead of jumping them.
            if (room === activeRoomRef.current) frameHold.take(notice);
            else {
              const list = filteredByRoomRef.current.get(room) ?? [];
              list.push(notice);
              filteredByRoomRef.current.set(room, list.slice(-20));
            }
          }
        },
      },
    );
    return () => sock.close();
  }, [token, authHeaders, refreshFriends, leaveVoice, frameHold]);

  // --- keep pinned to the bottom -----------------------------------------
  // Only autoscroll when the newest message changed (a message was appended);
  // prepending older history via loadOlder() must not yank the view down.
  //
  // And only when the view was already at the bottom. This used to scroll
  // unconditionally, so a message arriving while you were reading scrollback
  // threw you back down to the newest one mid-sentence. Your own messages are
  // the exception — sending one is an explicit "show me the bottom".
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const newest = messages[messages.length - 1];
    const last = newest?.id ?? null;
    const prevLast = lastMsgIdRef.current;
    if (last === prevLast) return;
    const isFirstLoad = prevLast === null;
    lastMsgIdRef.current = last;

    if (atBottomRef.current || isFirstLoad || newest?.fromUserId === me?.id) {
      el.scrollTop = el.scrollHeight;
      atBottomRef.current = true;
      setShowJumpToBottom(false);
      setMissedCount(0);
      return;
    }
    // Left where they are — but say so, or a message read past silently.
    setShowJumpToBottom(true);
    // Rows rather than updates: what a hidden tab held back, or a reconnect
    // filled in, lands as one update carrying many messages.
    const added = Math.max(1, countNewerThan(messages, prevLast ?? 0));
    setMissedCount((n) => n + added);
  }, [messages, me?.id]);

  // A hidden box has no scroll height, so rows that landed while the page was
  // off screen (a full buffer, a reconnect, the first page) were never
  // scrolled to. A view that was pinned to the bottom is pinned again here.
  useEffect(() => {
    const el = scrollRef.current;
    if (chatShown && el && atBottomRef.current) el.scrollTop = el.scrollHeight;
  }, [chatShown]);

  const jumpToBottom = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    atBottomRef.current = true;
    setShowJumpToBottom(false);
    setMissedCount(0);
  }, []);

  // --- restore scroll offset after prepending older messages -------------
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || prevScrollHeightRef.current == null) return;
    el.scrollTop += el.scrollHeight - prevScrollHeightRef.current;
    prevScrollHeightRef.current = null;
    loadingOlderRef.current = false;
  }, [messages]);

  // --- load older messages on scroll-to-top -------------------------------
  const loadOlder = useCallback(async () => {
    const el = scrollRef.current;
    if (!el || !base || loadingOlderRef.current || !hasMoreOlder) return;
    const oldest = messagesRef.current[0]?.id;
    if (oldest == null) return;
    loadingOlderRef.current = true;
    prevScrollHeightRef.current = el.scrollHeight;
    try {
      const res = await fetch(`${base}/messages?before=${oldest}&limit=50`, {
        headers: authHeaders,
      });
      if (!res.ok) {
        loadingOlderRef.current = false;
        prevScrollHeightRef.current = null;
        return;
      }
      const rows: ChatMessage[] = await res.json();
      if (rows.length < 50) setHasMoreOlder(false);
      if (rows.length === 0) {
        loadingOlderRef.current = false;
        prevScrollHeightRef.current = null;
        return;
      }
      setMessages((prev) => {
        const seen = new Set(prev.map((m) => m.id));
        const merged = [...rows.filter((m) => !seen.has(m.id)), ...prev];
        merged.sort((a, b) => a.id - b.id);
        return merged;
      });
    } catch {
      loadingOlderRef.current = false;
      prevScrollHeightRef.current = null;
    }
  }, [base, authHeaders, hasMoreOlder]);

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;

    // Recorded on every scroll so the autoscroll effect can ask "were they at
    // the bottom *before* this message arrived?". The tolerance covers
    // fractional scroll positions from zoom/HiDPI, where scrollTop +
    // clientHeight never exactly equals scrollHeight.
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const atBottom = distanceFromBottom <= NEAR_BOTTOM_PX;
    atBottomRef.current = atBottom;
    if (atBottom) {
      setShowJumpToBottom(false);
      setMissedCount(0);
    }

    if (loadingOlderRef.current || !hasMoreOlder) return;
    if (el.scrollTop < 150) loadOlder();
  }, [hasMoreOlder, loadOlder]);

  const flash = useCallback((msg: string) => {
    setNotice(msg);
    setTimeout(() => setNotice((n) => (n === msg ? null : n)), 4500);
  }, []);

  const setChannelLocked = useCallback(
    async (name: string, locked: boolean) => {
      const res = await fetch(`/api/chat/channels/${encodeURIComponent(name)}`, {
        method: "PATCH",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ locked }),
      });
      if (res.ok) {
        setChannels((prev) =>
          prev.map((c) => (c.name === name ? { ...c, locked } : c)),
        );
        flash(locked ? "Channel locked" : "Channel unlocked");
      } else
        setError(
          (await res.json().catch(() => ({}))).error ||
            `Couldn't ${locked ? "lock" : "unlock"} the channel`,
        );
    },
    [authHeaders, flash],
  );

  const runSearch = useCallback(
    async (q: string, cursor?: number) => {
      const filters = parseMessageQuery(q);
      // One letter would prefix-match most of the history.
      if (filters.words.join(" ").length < 2 && !usesStaffFilters(filters)) {
        setSearchResults([]);
        setSearchNext(null);
        setSearchError("");
        return;
      }
      const built = toSearchParams(filters, view === "channels" ? active : null);
      if ("badDate" in built) {
        setSearchResults([]);
        setSearchNext(null);
        setSearchError(`"${built.badDate}" isn't a date. Dates look like 2026-09-25.`);
        return;
      }
      if (cursor) built.params.set("cursor", String(cursor));
      setSearching(true);
      try {
        const res = await fetch(`/api/chat/search?${built.params}`, { headers: authHeaders });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          setSearchError(data.error || "Search failed");
          if (!cursor) setSearchResults([]);
          setSearchNext(null);
          return;
        }
        setSearchError("");
        setSearchScope(built.params.get("in") ?? "all");
        setSearchResults((prev) =>
          cursor && prev ? [...prev, ...(data.results ?? [])] : (data.results ?? []),
        );
        setSearchNext(data.nextCursor ?? null);
      } catch {
        setSearchError("Search failed");
        if (!cursor) setSearchResults([]);
      } finally {
        setSearching(false);
      }
    },
    [authHeaders, active, view],
  );

  const clearSearch = useCallback(() => {
    setSearchQ("");
    setSearchResults(null);
    setSearchNext(null);
    setSearchError("");
  }, []);

  const openSearchResult = useCallback(
    (m: ChatMessage) => {
      if (!m.room) return;
      clearSearch();
      setPlayOpen(false);
      if (channels.some((c) => c.name === m.room)) {
        setView("channels");
        setActive(m.room);
      }
      setJumpTo(m.id);
    },
    [channels, clearSearch],
  );

  // Same path as a search hit, for the Jump button on a report. Switching the
  // channel alone left the list at the bottom, so the reported message never
  // came into view; the jump effect loads around the id and scrolls to it.
  const openReportedMessage = useCallback(
    (room: string, messageId: number) => {
      closeModTools();
      setPlayOpen(false);
      // A match thread has no row in the list: open it where it lives.
      if (room.startsWith("m_")) {
        setView("channels");
        setThreadRoom({ room, closed: false });
        return;
      }
      if (channels.some((c) => c.name === room)) {
        setView("channels");
        setActive(room);
      }
      setJumpTo(messageId);
    },
    [channels, closeModTools],
  );

  // post a message to the current target and append it locally; returns it so
  // slash results (8ball/roll/flip) can reply to the original command.
  const postMessage = useCallback(
    async (
      content: string,
      replyToId?: number,
      linkCheck?: LinkCheckCardData,
      poll?: PollDraft,
    ): Promise<ChatMessage | null> => {
      if (!base) return null;
      try {
        const res = await fetch(`${base}/messages`, {
          method: "POST",
          headers: { ...authHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({ content, replyToId, linkCheck, poll }),
        });
        if (!res.ok) return null;
        const msg: ChatMessage = await res.json();
        setMessages((prev) =>
          appendMessage(prev, msg),
        );
        return msg;
      } catch {
        return null;
      }
    },
    [base, authHeaders],
  );

  // Ask the server to run a fun command (/flip, /roll, /8ball). The reply is
  // authored by Cherribot, so it can't be posted from here — this just asks,
  // and appends the bot's message locally the way postMessage does (the SSE
  // copy of the same row dedupes by id).
  const runBotCommand = useCallback(
    async (command: string, arg: string) => {
      if (!base) return;
      try {
        const res = await fetch(`${base}/bot`, {
          method: "POST",
          headers: { ...authHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({ command, arg }),
        });
        if (!res.ok) {
          const { error } = await res.json().catch(() => ({ error: "" }));
          flash(error || "That command didn't go through");
          return;
        }
        const msg: ChatMessage = await res.json();
        setMessages((prev) => appendMessage(prev, msg));
      } catch {
        flash("That command didn't go through");
      }
    },
    [base, authHeaders, flash],
  );

  // Same shape as runBotCommand: Cherribot posts the game card. A crash bet
  // that joins a running round gets that round's existing row back, which
  // appendMessage dedupes. Errors flash rather than setError, which sticks
  // until dismissed and a refused bet is not worth that.
  const runCasinoCommand = useCallback(
    async (raw: string) => {
      if (!active) return;
      try {
        const res = await fetch("/api/casino/command", {
          method: "POST",
          headers: { ...authHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({ room: active, text: raw }),
        });
        if (!res.ok) {
          const { error } = await res.json().catch(() => ({ error: "" }));
          flash(error || "That bet didn't go through");
          return;
        }
        const msg: ChatMessage = await res.json();
        // The card is authored by Cherribot, not us, so the autoscroll's
        // "your own message" exception does not cover it.
        atBottomRef.current = true;
        setMessages((prev) => appendMessage(prev, msg));
      } catch {
        flash("That bet didn't go through");
      }
    },
    [active, authHeaders, flash],
  );

  // Rewrite one of our own messages in place — used to swap a slash command's
  // "loading" placeholder for its result instead of posting a second message.
  const rewriteMessage = useCallback(
    async (id: number, content: string, linkCheck?: LinkCheckCardData) => {
      try {
        const res = await fetch(`/api/chat/messages/${id}`, {
          method: "PATCH",
          headers: { ...authHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({ content, linkCheck }),
        });
        if (!res.ok) return false;
        setMessages((prev) =>
          prev.map((m) =>
            m.id === id
              ? {
                  ...m,
                  content,
                  editedAt: new Date().toISOString(),
                  ...(linkCheck
                    ? { linkCheckJson: JSON.stringify(linkCheck) }
                    : {}),
                }
              : m,
          ),
        );
        return true;
      } catch {
        return false;
      }
    },
    [authHeaders],
  );

  /**
   * Run a `/command`. Returns the message text to send, or null if the command
   * handled itself (mod actions, /giphy). Unknown commands return the raw input
   * so they post literally.
   */
  const handleSlash = useCallback(
    async (raw: string): Promise<string | null> => {
      const sp = raw.indexOf(" ");
      const cmd = (sp === -1 ? raw.slice(1) : raw.slice(1, sp)).toLowerCase();
      const arg = sp === -1 ? "" : raw.slice(sp + 1).trim();
      const parts = arg ? arg.split(/\s+/) : [];
      const resolve = (t: string) => {
        const u = (t || "").replace(/^@/, "").toLowerCase();
        return members.find((m) => m.username.toLowerCase() === u);
      };
      const headers = { ...authHeaders, "Content-Type": "application/json" };
      const fail = async (res: Response, fb: string) =>
        setError((await res.json().catch(() => ({}))).error || fb);

      // Checked before the switch: an unknown command falls to `default` and
      // posts literally, which would put "/bj 100" in #general.
      if (SLASH_COMMANDS.some((c) => c.casino && c.name === cmd)) {
        if (activeChannel?.kind !== "casino")
          return (flash("Casino commands only work in #casino"), null);
        if (cmd === "casino") {
          setCasinoHelpOpen(true);
          return null;
        }
        if (cmd === "bal") {
          const res = await fetch("/api/me/wallet", { headers: authHeaders }).catch(() => null);
          const wallet = res?.ok ? await res.json().catch(() => null) : null;
          flash(
            typeof wallet?.coins === "number"
              ? `You have ${wallet.coins.toLocaleString()} coins`
              : "Couldn't load your balance",
          );
          return null;
        }
        if (cmd === "stats") {
          const who = parts[0] ? resolve(parts[0]) : null;
          if (parts[0] && !who) return (flash(`Couldn't find ${parts[0]}`), null);
          const id = who?.id ?? me?.id;
          if (!id) return null;
          const res = await fetch(`/api/casino/stats/${encodeURIComponent(id)}`, { headers: authHeaders }).catch(() => null);
          const s = res?.ok ? await res.json().catch(() => null) : null;
          flash(
            typeof s?.games === "number"
              ? `${who ? `@${s.username}: ` : ""}${casinoStatsLine(s)}`
              : "Couldn't load casino stats",
          );
          return null;
        }
        await runCasinoCommand(raw);
        return null;
      }

      switch (cmd) {
        case "shrug":
          return `${arg} ¯\\_(ツ)_/¯`.trim();
        case "tableflip":
          return `${arg} (╯°□°)╯︵ ┻━┻`.trim();
        case "unflip":
          return `${arg} ┬─┬ ノ( ゜-゜ノ)`.trim();
        case "lenny":
          return `${arg} ( ͡° ͜ʖ ͡°)`.trim();
        // Answered by Cherribot rather than posted as us: the result is a
        // roll, not something we said, so it comes back under the reserved bot
        // account. The server does the rolling and the posting; nothing is
        // echoed here, so the room sees one message either way.
        case "flip":
        case "roll":
        case "8ball":
          await runBotCommand(cmd, arg);
          return null;
        case "spoiler":
          return arg ? `||${arg}||` : null;
        case "giphy":
          setGifQuery(arg);
          setShowGif(true);
          return null;
        case "check": {
          if (!parts.length)
            return (setError("Usage: /check [filter] <url>"), null);
          // `/check filters` lists what the filter argument accepts. Not
          // ambiguous with a URL — a bare word has no dot to be a hostname.
          if (parts.length === 1 && parts[0].toLowerCase() === "filters") {
            const res = await fetch("/api/linkcheck/filters", {
              headers: authHeaders,
            });
            if (!res.ok) {
              await fail(res, "Couldn't load filters");
              return null;
            }
            const { filters }: { filters: CheckFilter[] } = await res.json();
            const orig = await postMessage(raw);
            for (const chunk of formatFilterList(filters))
              await postMessage(chunk, orig?.id);
            return null;
          }
          // Two words means the filter came first: `/check lightspeed
          // google.com`. One word is the URL and every filter runs.
          const [filterArg, target] =
            parts.length > 1 ? [parts[0], parts[1]] : ["", parts[0]];

          const pending: LinkCheckCardData = {
            url: target,
            status: "loading",
            filter: filterArg || undefined,
            results: [],
          };
          const sent = base
            ? await fetch(`${base}/messages`, {
                method: "POST",
                headers,
                body: JSON.stringify({ content: raw }),
              }).catch(() => null)
            : null;
          const refused = sent && !sent.ok ? await sent.json().catch(() => ({})) : null;
          let settle: (card: LinkCheckCardData) => Promise<unknown>;
          if (refused?.code === "private_check") {
            // The channel won't take this link, so the check runs for the
            // sender alone: nothing is posted and the card lives in this tab.
            const id =
              Math.max(0, ...messagesRef.current.map((m) => m.id)) +
              0.5 +
              (filteredSeqRef.current++ % 1000) / 10_000;
            setMessages((prev) =>
              appendMessage(prev, {
                id,
                fromUserId: me?.id ?? "",
                username: me?.username ?? "",
                avatarUrl: "",
                content: raw,
                badges: "[]",
                sentAt: new Date().toISOString(),
                room: activeRoomRef.current ?? "",
                replyToId: null,
                privateCheck: pending,
              }),
            );
            settle = async (card) =>
              setMessages((prev) =>
                prev.map((m) => (m.id === id ? { ...m, privateCheck: card } : m)),
              );
          } else {
            const orig: ChatMessage | null = sent?.ok ? await sent.json() : null;
            if (orig) setMessages((prev) => appendMessage(prev, orig));
            // The card goes up empty and is rewritten in place when the upstream
            // answers ~10s later, so the room sees a spinner rather than nothing.
            const loading = await postMessage("", orig?.id, pending);
            settle = async (card) => {
              if (loading) await rewriteMessage(loading.id, "", card);
              else await postMessage("", orig?.id, card);
            };
          }

          try {
            const res = await fetch(
              `/api/linkcheck?url=${encodeURIComponent(target)}` +
                (filterArg ? `&filter=${encodeURIComponent(filterArg)}` : ""),
              { headers: authHeaders },
            );
            const data: {
              url?: string;
              results?: LinkCheckRow[];
              error?: string;
            } = (await res.json().catch(() => null)) ?? {};
            if (!res.ok || !data.results?.length) {
              const why = data.error || "Link check failed";
              await settle({
                url: target,
                status: "error",
                error: why,
                results: [],
              });
              setError(why);
              return null;
            }
            await settle({
              url: data.url ?? target,
              status: "done",
              results: data.results,
            });
          } catch {
            await settle({
              url: target,
              status: "error",
              error: "Link check failed",
              results: [],
            });
            setError("Link check failed.");
          }
          return null;
        }
        case "timeout":
        case "mute": {
          const u = resolve(parts[0]);
          // "/mute @x 2h spam": a bare number is minutes, the rest is the reason.
          // No length used to lift the timeout silently; that's /untimeout now.
          const mins = parts[1] ? parseDurationMinutes(parts[1]) : null;
          if (!u) return (setError("User not found."), null);
          const reason = parts.slice(2).join(" ").trim() || undefined;
          if (!mins || !reason)
            return (setError("Usage: /timeout @user <length like 10m, 2h or 3d> <reason>"), null);
          const res = await fetch("/api/mod/mute", {
            method: "POST",
            headers,
            body: JSON.stringify({ userId: u.id, minutes: mins, reason, room: activeRoomRef.current }),
          });
          if (res.ok) flash(`⏳ Timed out ${u.username} for ${formatMinutes(mins)}`);
          else await fail(res, "Timeout failed");
          return null;
        }
        case "ban": {
          const u = resolve(parts[0]);
          // "/ban @x 7 alt account": a bare number is days. Without a length
          // ("/ban @x alt account") the ban is permanent and it's all reason.
          const mins = parts[1] ? parseDurationMinutes(parts[1], "d") : null;
          if (!u) return (setError("User not found."), null);
          const days = mins ? mins / 1440 : undefined;
          const reason = parts.slice(mins === null ? 1 : 2).join(" ").trim();
          if (!reason) return (setError("Usage: /ban @user [length] <reason>"), null);
          const res = await fetch("/api/mod/ban", {
            method: "POST",
            headers,
            body: JSON.stringify({ userId: u.id, days, reason, room: activeRoomRef.current }),
          });
          if (res.ok) {
            flash(`🔨 Banned ${u.username}${days ? ` for ${formatMinutes(days * 1440)}` : ""}`);
            const data = await res.json().catch(() => ({}));
            const alts = await offerAltBans(
              u.username,
              { days, reason, noAppeal: false },
              data.altSuggestions,
              authHeaders,
              activeRoomRef.current,
            );
            if (alts.length) flash(`🔨 Also banned ${alts.map((a) => `@${a}`).join(", ")}`);
          } else await fail(res, "Ban failed");
          return null;
        }
        case "untimeout":
        case "unmute": {
          const u = resolve(parts[0]);
          if (!u) return (setError("User not found."), null);
          const res = await fetch("/api/mod/mute", {
            method: "POST",
            headers,
            body: JSON.stringify({ userId: u.id, minutes: 0, room: activeRoomRef.current }),
          });
          if (res.ok) flash(`Lifted ${u.username}'s timeout`);
          else await fail(res, "Couldn't lift the timeout");
          return null;
        }
        case "warn": {
          const u = resolve(parts[0]);
          const reason = parts.slice(1).join(" ").trim();
          if (!u) return (setError("User not found."), null);
          if (!reason) return (setError("Usage: /warn @user <reason>"), null);
          const res = await fetch("/api/mod/warn", {
            method: "POST",
            headers,
            body: JSON.stringify({ userId: u.id, reason, room: activeRoomRef.current }),
          });
          if (res.ok) flash(`⚠️ Warned ${u.username}`);
          else await fail(res, "Warn failed");
          return null;
        }
        case "unban": {
          const u = resolve(parts[0]);
          if (!u) return (setError("User not found."), null);
          const res = await fetch("/api/mod/unban", {
            method: "POST",
            headers,
            body: JSON.stringify({ userId: u.id, room: activeRoomRef.current }),
          });
          if (res.ok) flash(`Unbanned ${u.username}`);
          else await fail(res, "Unban failed");
          return null;
        }
        case "lock":
        case "unlock": {
          if (view !== "channels" || !active)
            return (setError("Locking only works in channels."), null);
          await setChannelLocked(active, cmd === "lock");
          return null;
        }
        case "slowmode": {
          if (view !== "channels" || !active)
            return (setError("Slowmode only works in channels."), null);
          // parseFloat, not parseInt, so "/slowmode 0.5" is half a second
          // rather than off. Rounded to 0.01s so a stray float cannot set a
          // value nobody can reproduce; the server clamps the upper bound.
          const raw = parts[0] ?? "";
          const parsed = raw === "" ? 0 : Number.parseFloat(raw);
          if (!Number.isFinite(parsed) || parsed < 0)
            return (
              setError("Usage: /slowmode <seconds> — decimals allowed, e.g. 0.5"),
              null
            );
          const sec = Math.min(Math.round(parsed * 100) / 100, 21600);
          const res = await fetch(`/api/chat/channels/${active}`, {
            method: "PATCH",
            headers,
            body: JSON.stringify({ slowmode: sec }),
          });
          if (res.ok) {
            setChannels((prev) =>
              prev.map((c) => (c.name === active ? { ...c, slowmode: sec } : c)),
            );
            flash(sec ? `🐌 Slowmode set to ${sec}s` : "Slowmode off");
          } else await fail(res, "Couldn't set slowmode");
          return null;
        }
        case "purge": {
          if (view !== "channels" || !active)
            return (setError("Purge only works in channels."), null);
          if (!parts[0]) return (setError("Usage: /purge <count>"), null);
          const n = Math.max(1, Math.min(parseInt(parts[0]) || 0, 100));
          const res = await fetch(`/api/chat/channels/${active}/purge`, {
            method: "POST",
            headers,
            body: JSON.stringify({ count: n }),
          });
          if (res.ok) flash(`🧹 Deleted ${(await res.json()).deleted} messages`);
          else await fail(res, "Purge failed");
          return null;
        }
        case "startlog": {
          if (view !== "channels" || !active)
            return (setError("Audit logging can only start in a server channel."), null);
          const res = await fetch("/api/chat/audit/start", {
            method: "POST",
            headers,
            body: JSON.stringify({ channelName: active }),
          });
          if (res.ok) {
            const data: { state: "enabled" | "moved" | "unchanged" } = await res.json();
            flash(
              data.state === "moved"
                ? `Audit logging moved to #${active}`
                : data.state === "unchanged"
                  ? `Audit logging is already enabled in #${active}`
                  : `Audit logging enabled in #${active}`,
            );
          } else await fail(res, "Couldn't start audit logging");
          return null;
        }
        case "stoplog": {
          const res = await fetch("/api/chat/audit/stop", {
            method: "POST",
            headers,
            body: "{}",
          });
          if (res.ok) {
            const data: { state: "disabled" | "already_disabled" } = await res.json();
            flash(
              data.state === "already_disabled"
                ? "Audit logging is already disabled"
                : "Audit logging disabled",
            );
          } else await fail(res, "Couldn't stop audit logging");
          return null;
        }
        case "startchatlog": {
          if (view !== "channels" || !active)
            return (setError("Chat logging can only start in a server channel."), null);
          const res = await fetch("/api/chat/chat-log/start", {
            method: "POST",
            headers,
            body: JSON.stringify({ channelName: active }),
          });
          if (res.ok) {
            const data: { state: "enabled" | "moved" | "unchanged" } = await res.json();
            flash(
              data.state === "moved"
                ? `Chat logging moved to #${active}`
                : data.state === "unchanged"
                  ? `Chat logging is already enabled in #${active}`
                  : `Chat logging enabled in #${active}`,
            );
          } else await fail(res, "Couldn't start chat logging");
          return null;
        }
        case "stopchatlog": {
          const res = await fetch("/api/chat/chat-log/stop", {
            method: "POST",
            headers,
            body: "{}",
          });
          if (res.ok) {
            const data: { state: "disabled" | "already_disabled" } = await res.json();
            flash(
              data.state === "already_disabled"
                ? "Chat logging is already disabled"
                : "Chat logging disabled",
            );
          } else await fail(res, "Couldn't stop chat logging");
          return null;
        }
        case "lockall":
        case "unlockall": {
          const chatLocked = cmd === "lockall";
          const res = await fetch("/api/mod/lockdown", {
            method: "POST",
            headers,
            body: JSON.stringify({ chatLocked }),
          });
          if (!res.ok) return (await fail(res, "Couldn't change the lockdown"), null);
          // Refetched rather than patched locally: lifting a lockdown must
          // leave channels that were locked on their own still locked.
          const list = await fetch("/api/chat/channels", { headers: authHeaders });
          if (list.ok) setChannels(await list.json());
          flash(chatLocked ? "Every channel is locked" : "Lockdown lifted");
          return null;
        }
        case "lockvc":
        case "unlockvc": {
          const voiceLocked = cmd === "lockvc";
          const res = await fetch("/api/mod/lockdown", {
            method: "POST",
            headers,
            body: JSON.stringify({ voiceLocked }),
          });
          if (!res.ok) return (await fail(res, "Couldn't change the voice lock"), null);
          flash(voiceLocked ? "Voice is locked" : "Voice is open again");
          return null;
        }
        case "pausesignups":
        case "resumesignups": {
          const given = parts[0] ?? "";
          const minutes =
            cmd === "resumesignups" ? 0 : given === "" ? 60 : Number.parseInt(given, 10);
          if (!Number.isFinite(minutes) || minutes < 0)
            return (setError("Usage: /pausesignups [minutes]"), null);
          const res = await fetch("/api/mod/lockdown", {
            method: "POST",
            headers,
            body: JSON.stringify({ signupsPausedMinutes: minutes }),
          });
          if (!res.ok) return (await fail(res, "Couldn't change sign-ups"), null);
          const data: { signupsPausedUntil: string | null } = await res.json();
          flash(
            data.signupsPausedUntil
              ? `Sign-ups paused until ${new Date(data.signupsPausedUntil).toLocaleTimeString()}`
              : "Sign-ups are open",
          );
          return null;
        }
        default:
          return raw; // unknown command → send literally
      }
    },
    [
      members,
      authHeaders,
      base,
      me,
      view,
      active,
      flash,
      postMessage,
      rewriteMessage,
      runBotCommand,
      setChannelLocked,
      activeChannel,
      runCasinoCommand,
    ],
  );

  const send = useCallback(async () => {
    // Chrome only shows the permission prompt from a user gesture; the
    // first message sent is the one moment we reliably have one.
    void requestNotificationPermission();
    const raw = input.trim();
    // A poll is a message in its own right, so an empty box is still sendable
    // while one is attached — the question carries the content.
    if ((!raw && !pollDraft) || !base) return;
    let content = raw;
    if (raw.startsWith("/")) {
      const result = await handleSlash(raw);
      if (result === null) {
        setInput("");
        return;
      }
      content = result;
    }
    const replyToId = replyingTo?.id;
    const outgoingPoll = pollDraft;
    setInput("");
    setReplyingTo(null);
    setShowEmoji(false);
    setEmojiToken(null);
    setEmojiMatches([]);
    setPollDraft(null);
    setComposingPoll(false);
    try {
      const res = await fetch(`${base}/messages`, {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({
          content,
          replyToId,
          poll: outgoingPoll ?? undefined,
        }),
      });
      if (res.ok) {
        // Append immediately (deduped) so it shows even if SSE is buffered.
        const msg: ChatMessage = await res.json();
        setMessages((prev) =>
          appendMessage(prev, msg),
        );
        setError(null);
      } else {
        const body = await res.json().catch(() => ({}));
        setError(body.error || "Message failed to send.");
        setInput(raw);
        // Hand the draft back rather than making them rebuild it.
        if (outgoingPoll) setPollDraft(outgoingPoll);
      }
    } catch {
      setError("Message failed to send.");
      setInput(raw);
      if (outgoingPoll) setPollDraft(outgoingPoll);
    }
  }, [input, base, authHeaders, replyingTo, handleSlash, pollDraft]);

  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const [pendingImage, setPendingImage] = useState<File | null>(null);
  const pendingImageUrl = useMemo(
    () => (pendingImage ? URL.createObjectURL(pendingImage) : null),
    [pendingImage],
  );
  useEffect(
    () => () => {
      if (pendingImageUrl) URL.revokeObjectURL(pendingImageUrl);
    },
    [pendingImageUrl],
  );

  // When an image or GIF is refused because the channel doesn't take media,
  // point at one that does instead of leaving a bare error. Returns whether
  // there was somewhere to point.
  const offerMediaChannel = useCallback(async (): Promise<boolean> => {
    const usable = (c: ChatChannel) => c.allowMedia && c.kind !== "voice" && c.canPost !== false;
    const target =
      channels.find((c) => c.name === "media" && usable(c)) ??
      channels.find((c) => c.name !== active && usable(c));
    if (!target) return false;
    const go = await confirmDialog({
      title: "Images and GIFs aren't allowed here",
      message: `Post it in #${target.name} instead.`,
      confirmText: `Go to #${target.name}`,
      cancelText: "Stay here",
    });
    if (go) {
      setActive(target.name);
      setMobileShowList(false);
    }
    return true;
  }, [channels, active]);

  const uploadImage = useCallback(
    async (file: File) => {
      if (!base) return;
      setUploading(true);
      const fd = new FormData();
      fd.append("file", file);
      if (input.trim()) fd.append("caption", input.trim());
      if (replyingTo) fd.append("replyToId", String(replyingTo.id));
      try {
        const res = await fetch(`${base}/upload`, {
          method: "POST",
          headers: authHeaders,
          body: fd,
        });
        if (res.ok) {
          const msg: ChatMessage = await res.json();
          setMessages((prev) =>
            appendMessage(prev, msg),
          );
          setInput("");
          setReplyingTo(null);
          setPendingImage(null);
          setError(null);
        } else {
          const body = await res.json().catch(() => ({}));
          if (body.code === "media_not_allowed" && (await offerMediaChannel())) setError(null);
          else setError(body.error || "Upload failed.");
        }
      } catch {
        setError("Upload failed.");
      } finally {
        setUploading(false);
        if (fileRef.current) fileRef.current.value = "";
      }
    },
    [base, input, replyingTo, authHeaders, offerMediaChannel],
  );

  // fetch trending/search GIFs while the picker is open (debounced)
  useEffect(() => {
    if (!showGif) return;
    const t = setTimeout(
      async () => {
        setGifLoading(true);
        try {
          const res = await fetch(
            `/api/giphy?q=${encodeURIComponent(gifQuery)}`,
            { headers: authHeaders },
          );
          if (res.ok) setGifResults(await res.json());
        } catch {
          /* ignore */
        } finally {
          setGifLoading(false);
        }
      },
      gifQuery ? 350 : 0,
    );
    return () => clearTimeout(t);
  }, [showGif, gifQuery, authHeaders]);

  // The picker's id goes to the server, not the URL it rendered: the server
  // resolves it through Giphy, so a message can only hold a real GIF from the
  // corpus rather than any file that happens to sit on a giphy.com host.
  const sendGif = useCallback(
    async (gifId: string) => {
      if (!base) return;
      const content = input.trim();
      const replyToId = replyingTo?.id;
      setShowGif(false);
      setGifQuery("");
      setInput("");
      setReplyingTo(null);
      try {
        const res = await fetch(`${base}/messages`, {
          method: "POST",
          headers: { ...authHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({ content: content || undefined, gifId, replyToId }),
        });
        if (res.ok) {
          const msg: ChatMessage = await res.json();
          setMessages((prev) =>
            appendMessage(prev, msg),
          );
          setError(null);
        } else {
          const b = await res.json().catch(() => ({}));
          if (b.code === "media_not_allowed" && (await offerMediaChannel())) setError(null);
          else setError(b.error || "Couldn't send GIF.");
        }
      } catch {
        setError("Couldn't send GIF.");
      }
    },
    [base, input, replyingTo, authHeaders, offerMediaChannel],
  );

  const toggleGifFav = useCallback((fav: GifFav) => {
    const cur = readSettings().gifFavorites;
    patchSettings({
      gifFavorites: cur.some((f) => f.id === fav.id)
        ? cur.filter((f) => f.id !== fav.id)
        : [fav, ...cur].slice(0, GIF_FAV_MAX),
    });
  }, []);

  const sendShare = useCallback(
    async (share: {
      trackShare?: Record<string, unknown>;
      sharedPlaylistId?: string;
      partyInvite?: Record<string, unknown>;
    }) => {
      if (!base) return;
      const replyToId = replyingTo?.id;
      setShowShare(false);
      setReplyingTo(null);
      try {
        const res = await fetch(`${base}/messages`, {
          method: "POST",
          headers: { ...authHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({ ...share, replyToId }),
        });
        if (res.ok) {
          const msg: ChatMessage = await res.json();
          setMessages((prev) =>
            appendMessage(prev, msg),
          );
          setError(null);
        } else {
          const b = await res.json().catch(() => ({}));
          setError(b.error || "Couldn't share.");
        }
      } catch {
        setError("Couldn't share.");
      }
    },
    [base, replyingTo, authHeaders],
  );

  // Lazily load the user's playlists + recently played tracks the first time
  
  
  const ensureShareDataLoaded = useCallback(() => {
    if (shareLoaded) return;
    setShareLoaded(true);
    (async () => {
      try {
        const res = await fetch("/api/playlists", { headers: authHeaders });
        if (res.ok) {
          const data = await res.json();
          setSharePlaylists(
            (data.playlists ?? []).map((p: SharePlaylist) => ({
              id: p.id,
              name: p.name,
              tracks: p.tracks,
            })),
          );
        }
      } catch {
        
      }
      const v = readJson<unknown>(MUSIC_RECENT_KEY, []);
      if (Array.isArray(v)) setShareRecent(v.slice(0, 12));
    })();
  }, [shareLoaded, authHeaders]);

  useEffect(() => {
    if (showShare) ensureShareDataLoaded();
  }, [showShare, ensureShareDataLoaded]);

  const playSharedTrack = useCallback((track: Track) => {
    if (!isCherriHostAvailable()) return;
    const cmd: MusicCommand = { type: "cherri:music:play", track, queue: [track] };
    try {
      window.parent.postMessage(cmd, "*");
    } catch {
      
    }
  }, []);

  
  const dispatchParty = useCallback((cmd: PartyCommand) => {
    if (!isCherriHostAvailable()) return;
    try {
      window.parent.postMessage(cmd, "*");
    } catch {
      
    }
  }, []);

  const [partyRoster, setPartyRoster] = useState<PartyRoster | null>(null);
  useEffect(() => {
    if (!isCherriHostAvailable()) return;
    const handler = (e: MessageEvent) => {
      const data = e.data as
        | { type?: string; roster?: PartyRoster | null }
        | undefined;
      if (data?.type !== "cherri:party:state") return;
      setPartyRoster(data.roster ?? null);
    };
    window.addEventListener("message", handler);
    dispatchParty({ type: "cherri:party:request-state" });
    return () => window.removeEventListener("message", handler);
  }, [dispatchParty]);

  
  
  useEffect(() => {
    let pending: string | null = null;
    try {
      pending = localStorage.getItem(PARTY_INVITE_KEY);
    } catch {
      
    }
    if (pending) {
      setShowShare(true);
      try {
        localStorage.removeItem(PARTY_INVITE_KEY);
      } catch {
        
      }
    }
  }, []);

  const joinParty = useCallback(
    (partyId: string) => {
      dispatchParty({ type: "cherri:party:join", partyId });
      dispatchParty({ type: "cherri:party:open-music" });
    },
    [dispatchParty],
  );

  const [trackAddMenu, setTrackAddMenu] = useState<Track | null>(null);

  const addSharedTrackToPlaylist = useCallback(
    async (playlistId: string, track: Track) => {
      const pl = sharePlaylists.find((p) => p.id === playlistId);
      setTrackAddMenu(null);
      if (!pl || pl.tracks.some((t) => t.id === track.id)) return;
      const nextTracks = [...pl.tracks, track];
      setSharePlaylists((prev) =>
        prev.map((p) => (p.id === playlistId ? { ...p, tracks: nextTracks } : p)),
      );
      await fetch(`/api/playlists/${playlistId}`, {
        method: "PATCH",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ tracks: nextTracks }),
      }).catch(() => {});
    },
    [sharePlaylists, authHeaders],
  );

  // promptDialog's input has no maxLength, so the cap is applied to the
  // answer, as the Music page does.
  const newPlaylistWithSharedTrack = useCallback(
    async (track: Track) => {
      setTrackAddMenu(null);
      const answer = await promptDialog({
        title: "New playlist",
        placeholder: "Playlist name",
        confirmText: "Create",
        required: true,
      });
      const name = answer?.trim().slice(0, PLAYLIST_NAME_MAX);
      if (!name) return;
      try {
        const res = await fetch("/api/playlists", {
          method: "POST",
          headers: { ...authHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({ name, tracks: [track] }),
        });
        if (!res.ok) throw new Error("failed");
        const { playlist } = (await res.json()) as { playlist: SharePlaylist };
        setSharePlaylists((prev) => [
          { id: playlist.id, name: playlist.name, tracks: playlist.tracks },
          ...prev,
        ]);
        flash(`Added to ${playlist.name}`);
      } catch {
        setError("Couldn't create the playlist.");
      }
    },
    [authHeaders, flash],
  );

  const [savedPlaylistShares, setSavedPlaylistShares] = useState<Set<string>>(new Set());

  const saveSharedPlaylist = useCallback(
    async (playlistId: string) => {
      try {
        const res = await fetch(`/api/playlists/${playlistId}`, { headers: authHeaders });
        if (!res.ok) return;
        const data = await res.json();
        const pl = data.playlist;
        await fetch("/api/playlists", {
          method: "POST",
          headers: { ...authHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({ name: pl.name, tracks: pl.tracks }),
        });
        setSavedPlaylistShares((prev) => new Set(prev).add(playlistId));
      } catch {
        
      }
    },
    [authHeaders],
  );

  const insertEmoji = useCallback((emoji: string) => {
    setInput((prev) => prev + emoji);
    inputRef.current?.focus();
  }, []);

  
  const detectEmojiToken = useCallback((value: string, caret: number) => {
    const before = value.slice(0, caret);
    const m = before.match(/(^|\s):([a-zA-Z0-9_+-]{1,30})$/);
    if (!m) {
      setEmojiToken(null);
      setEmojiMatches([]);
      return;
    }
    const query = m[2];
    const idx = emojiIndexRef.current;
    const matches = emojiSuggestions(query, idx);
    if (matches.length === 0) {
      setEmojiToken(null);
      setEmojiMatches([]);
      return;
    }
    setEmojiToken({ start: caret - query.length - 1, query });
    setEmojiMatches(matches);
    setEmojiSel(0);
  }, []);

  
  useEffect(() => {
    loadEmojiIndex().then((idx) => {
      emojiIndexRef.current = idx;
    });
  }, []);

  const closeEmojiAutocomplete = useCallback(() => {
    setEmojiToken(null);
    setEmojiMatches([]);
  }, []);

  const applyEmojiMatch = useCallback(
    (char: string) => {
      setInput((prev) => {
        if (!emojiToken) return prev + char;
        const end = emojiToken.start + 1 + emojiToken.query.length;
        const next = prev.slice(0, emojiToken.start) + char + " " + prev.slice(end);
        const caret = emojiToken.start + char.length + 1;
        requestAnimationFrame(() => {
          const el = inputRef.current;
          if (el) {
            el.focus();
            el.setSelectionRange(caret, caret);
          }
        });
        return next;
      });
      closeEmojiAutocomplete();
    },
    [emojiToken, closeEmojiAutocomplete],
  );

  
  const detectMentionToken = useCallback(
    (value: string, caret: number) => {
      const before = value.slice(0, caret);
      const m = before.match(/(^|\s)@([a-zA-Z0-9_]{0,24})$/);
      if (!m) {
        setMentionToken(null);
        setMentionMatches([]);
        return;
      }
      const raw = m[2];
      const query = raw.toLowerCase();
      // Only suggest @everyone/@here to users the server would actually let
      // ping with them — otherwise the picker advertises a no-op.
      const specials: MentionItem[] = [
        ...(can(myPerms, PERMISSIONS.MENTION_EVERYONE)
          ? [
              { username: "everyone", label: "Notify everyone in the channel" },
              { username: "here", label: "Notify online members" },
            ]
          : []),
        ...(can(myPerms, PERMISSIONS.PING_STAFF)
          ? [{ username: "staff", label: "Page every staff member, online or not" }]
          : []),
      ].filter((s) => s.username.startsWith(query));
      const memberMatches: MentionItem[] = members
        .filter(
          (mb) =>
            mb.username.toLowerCase().includes(query) ||
            (mb.display || "").toLowerCase().includes(query),
        )
        .slice(0, 8)
        .map((mb) => ({
          username: mb.username,
          label: mb.display || mb.username,
          pfp: mb.pfp,
        }));
      const matches = [...specials, ...memberMatches];
      if (matches.length === 0) {
        setMentionToken(null);
        setMentionMatches([]);
        return;
      }
      setMentionToken({ start: caret - raw.length - 1, query: raw });
      setMentionMatches(matches);
      setMentionSel(0);
    },
    [members, myPerms],
  );

  const closeMentionAutocomplete = useCallback(() => {
    setMentionToken(null);
    setMentionMatches([]);
  }, []);

  const applyMentionMatch = useCallback(
    (username: string) => {
      setInput((prev) => {
        if (!mentionToken) return prev + `@${username} `;
        const end = mentionToken.start + 1 + mentionToken.query.length;
        const next =
          prev.slice(0, mentionToken.start) +
          `@${username} ` +
          prev.slice(end);
        const caret = mentionToken.start + username.length + 2;
        requestAnimationFrame(() => {
          const el = inputRef.current;
          if (el) {
            el.focus();
            el.setSelectionRange(caret, caret);
          }
        });
        return next;
      });
      closeMentionAutocomplete();
    },
    [mentionToken, closeMentionAutocomplete],
  );

  const [reactingTo, setReactingTo] = useState<number | null>(null);

  const openReactionPicker = useCallback((messageId: number) => {
    setReactingTo((cur) => (cur === messageId ? null : messageId));
  }, []);

  const [msgMenu, setMsgMenu] = useState<{ id: number; x: number; y: number } | null>(null);
  const closeMsgMenu = useCallback(() => setMsgMenu(null), []);
  const [navMenu, setNavMenu] = useState<{ x: number; y: number; channel?: string; category?: number } | null>(null);
  const closeNavMenu = useCallback(() => setNavMenu(null), []);
  const [voiceMenu, setVoiceMenu] = useState<{ userId: string; x: number; y: number } | null>(null);
  const closeVoiceMenu = useCallback(() => setVoiceMenu(null), []);
  const [attachMenu, setAttachMenu] = useState<{ x: number; y: number } | null>(null);
  const closeAttachMenu = useCallback(() => setAttachMenu(null), []);
  // Silent on success like a native copy; only a blocked clipboard
  // (cloaked about:blank, iframe without permission) says anything.
  const copy = useCallback(
    async (text: string) => {
      if (!(await copyText(text))) flash("Couldn't copy, the browser blocked the clipboard.");
    },
    [flash],
  );

  const toggleReaction = useCallback(
    async (messageId: number, emoji: string) => {
      setReactingTo(null);

      const toggle = () =>
        setMessages((prev) =>
          prev.map((m) => {
            if (m.id !== messageId) return m;
            const groups = m.reactions ? m.reactions.map((g) => ({ ...g, userIds: [...g.userIds] })) : [];
            const g = groups.find((x) => x.emoji === emoji);
            const myId = me?.id;
            if (g && myId) {
              if (g.userIds.includes(myId)) {
                g.userIds = g.userIds.filter((u) => u !== myId);
              } else {
                g.userIds.push(myId);
              }
            } else if (myId) {
              groups.push({ emoji, userIds: [myId] });
            }
            return { ...m, reactions: groups.filter((x) => x.userIds.length > 0) };
          }),
        );
      toggle();
      try {
        const res = await fetch(`/api/chat/messages/${messageId}/react`, {
          method: "POST",
          headers: { ...authHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({ emoji }),
        });
        if (res.ok) {
          const data = await res.json();
          setMessages((prev) =>
            prev.map((m) =>
              m.id === messageId ? { ...m, reactions: data.reactions } : m,
            ),
          );
        } else {
          // Toggling twice undoes it: a timed-out user otherwise saw their
          // reaction stick until the next reload.
          toggle();
          flash((await res.json().catch(() => ({}))).error || "Couldn't react");
        }
      } catch {

      }
    },
    [authHeaders, me, flash],
  );

  // document.getElementById cannot see into the closed shadow root the app
  // mounts in (src/main.tsx), so rows are looked up from the list's own ref.
  const scrollToMessage = useCallback((id: number) => {
    const el = findMessageEl(id);
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    el.classList.add("bg-(--accent)/10");
    setTimeout(() => el.classList.remove("bg-(--accent)/10"), 1200);
  }, []);

  const [profile, setProfile] = useState<ProfileData | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);
  const [friendState, setFriendState] = useState<string>("");
  const closeProfile = useCallback(() => {
    setProfile(null);
    setProfileLoading(false);
  }, []);

  // Escape closes the topmost of the lightbox, the new-channel modal and the
  // profile card. Bubble phase on purpose: a dialog.tsx dialog opened over one
  // of them takes the key in the capture phase and stops it. The flag is for
  // Settings, which raises it but lets the key through.
  useEffect(() => {
    if (!lightboxUrl && !creating && !profile && !profileLoading) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (document.body.dataset.cherriModalOpen === "true") return;
      // Hidden shell tabs share this window: Escape pressed in another tab
      // must not close a card nobody is looking at.
      if (!chatRootRef.current?.offsetParent) return;
      if (lightboxUrl) setLightboxUrl(null);
      else if (creating) setCreating(false);
      else closeProfile();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lightboxUrl, creating, profile, profileLoading, closeProfile]);

  // Typing anywhere on the page goes into the composer. Capture phase on
  // window so this runs before Music's bubble-phase letter shortcuts, which
  // then see a focused textarea and stand down instead of also firing. Space
  // is left alone so it still presses a focused button or spoiler.
  // ponytail: split view with focus on the other pane's button still hands
  // keys to the composer.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = inputRef.current;
      // offsetParent is null while the chat tab is hidden with display:none.
      if (!el || !el.offsetParent) return;
      if (e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1 || e.key === " ") return;
      if (
        lightboxUrl || profile || profileLoading || msgMenu || navMenu || voiceMenu ||
        showRoles || showModTools || settingsChannel ||
        document.body.dataset.cherriModalOpen === "true"
      )
        return;
      const active = deepActiveElement() as HTMLElement | null;
      if (active && (isTypingElement(active) || tagIs(active, "iframe"))) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [lightboxUrl, profile, profileLoading, msgMenu, navMenu, voiceMenu, showRoles, showModTools, settingsChannel]);

  const canModerate = useMemo(
    () =>
      can(myPerms, PERMISSIONS.MUTE_MEMBERS) ||
      can(myPerms, PERMISSIONS.BAN_MEMBERS),
    [myPerms],
  );

  // Anyone holding a moderation bit gets the search filters, as on the server.
  const staffSearch = can(myPerms, MODERATOR_PERMISSIONS);
  const searchChannels = useMemo(
    () => channels.filter((c) => c.kind !== "voice").map((c) => c.name),
    [channels],
  );

  const canVoiceMute = useMemo(
    () => can(myPerms, PERMISSIONS.MUTE_MEMBERS),
    [myPerms],
  );
  // Same bit as voice mute: trial mods run calls too.
  const canVoiceDisconnect = useMemo(
    () => can(myPerms, PERMISSIONS.MUTE_MEMBERS),
    [myPerms],
  );

  // Broader than canModerate (mute/ban specifically) — this gates whether the
  // moderation sidebar shows at all, so it also covers kick/warn/tag/owner-only
  // permissions that don't imply mute/ban.
  const hasModAccess = useMemo(
    () =>
      canModerate ||
      can(myPerms, PERMISSIONS.KICK_MEMBERS) ||
      can(myPerms, PERMISSIONS.WARN_MEMBERS) ||
      can(myPerms, PERMISSIONS.MANAGE_ROLES) ||
      can(myPerms, PERMISSIONS.MANAGE_ACCOUNTS) ||
      can(myPerms, PERMISSIONS.MANAGE_PROFILES) ||
      can(myPerms, PERMISSIONS.MANAGE_TRUST) ||
      can(myPerms, PERMISSIONS.MANAGE_BADGES) ||
      can(myPerms, PERMISSIONS.MANAGE_NETWORK_BANS) ||
      can(myPerms, PERMISSIONS.RESET_PASSWORDS) ||
      can(myPerms, PERMISSIONS.ADMINISTRATOR),
    [myPerms, canModerate],
  );

  // Whether the profile popout's moderation sidebar will render — the outer
  // modal card's width has to agree with this too, otherwise the sidebar
  // renders into the DOM but gets clipped by the card's own overflow-hidden.
  // Owners get it on their own profile too; the server lets them act on themselves.
  const modsSelf = can(myPerms, PERMISSIONS.ADMINISTRATOR);
  const hasModPanel =
    !!profile && hasModAccess && !!me && (profile.id !== me.id || modsSelf);

  const openProfile = useCallback(
    async (username: string) => {
      setProfile(null);
      setFriendState("");
      setProfileRoles([]);
      setProfileLoading(true);
      try {
        const res = await fetch(
          `/api/users/profile/${encodeURIComponent(username)}`,
          { headers: authHeaders },
        );
        if (res.ok) {
          const data = await res.json();
          const p = data.user ?? data;
          setProfile({
            ...p,
            badges: Array.isArray(p.badges)
              ? p.badges
              : parseBadges(p.badges ?? ""),
          });
          // Opening someone's card counts as a profile view, same as
          // hitting /profile/view/:handle. Fire-and-forget — the server
          // dedupes per viewer over 24h and skips self-views, so popping
          // the same card repeatedly can't inflate anyone's count.
          if (authHeaders.Authorization) {
            fetch(`/api/users/${encodeURIComponent(username)}/view`, {
              method: "POST",
              headers: authHeaders,
            }).catch(() => {});
          }

          fetch(`/api/users/${encodeURIComponent(p.id)}/roles`, {
            headers: authHeaders,
          })
            .then((r) => (r.ok ? r.json() : []))
            .then(setProfileRoles)
            .catch(() => {});
          if (can(myPerms, PERMISSIONS.MANAGE_ROLES) && allRoles.length === 0) {
            fetch("/api/roles", { headers: authHeaders })
              .then((r) => (r.ok ? r.json() : []))
              .then(setAllRoles)
              .catch(() => {});
          }
        }
      } finally {
        setProfileLoading(false);
      }
    },
    [authHeaders, myPerms, allRoles.length],
  );

  // --- direct messages: the store lives in lib/dms.ts, the views in components/dm ---
  const [dmRequestsOpen, setDmRequestsOpen] = useState(false);
  const dmUnread = useDmUnread();
  const dmRequestCount = useDmRequestCount();
  const dmCanMessage = useDmCanMessage();
  const meIdRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    meIdRef.current = me?.id;
  }, [me?.id]);
  useEffect(() => {
    if (!token) return;
    return startDms(token, { meId: () => meIdRef.current, onIncoming: () => playPing() });
  }, [token]);
  useEffect(() => {
    if (view !== "dms") setActiveDm(null);
  }, [view]);
  const dmFriends = useMemo(
    () =>
      friends.map((f) => ({
        id: f.user.id,
        username: f.user.username,
        displayName: f.user.display,
        avatarUrl: f.user.pfp,
      })),
    [friends],
  );
  const selectDm = useCallback((id: string) => {
    setView("dms");
    setDmRequestsOpen(false);
    setActiveDm(id);
    setMobileShowList(false);
  }, []);
  const messageUser = useCallback(
    async (userId: string) => {
      try {
        const { conversation } = await dmApi.open(userId);
        rememberConversation(conversation);
        setProfile(null);
        selectDm(conversation.id);
      } catch (err) {
        flash(dmErrorText(err));
      }
    },
    [selectDm, flash],
  );
  const renderDmBody = useCallback(
    (text: string) => renderContent(text, NO_USERNAMES, openProfile),
    [openProfile],
  );

  // The DM components cannot import this page, so its emoji picker and image
  // lookup go in as props, like renderDmBody.
  const dmEmoji = useMemo(
    () => ({
      renderPicker: (onPick: (emoji: string) => void, onClose: () => void, below?: boolean) => (
        <MessageReactionPicker onPick={onPick} onClose={onClose} below={below} />
      ),
      renderComposerPicker: (onPick: (emoji: string) => void, onClose: () => void) => (
        <EmojiPanel onPick={onPick} onClose={onClose} />
      ),
      suggest: (query: string) => emojiSuggestions(query, emojiIndexRef.current),
      renderSuggest: (
        query: string,
        matches: [string, string][],
        sel: number,
        onHover: (i: number) => void,
        onPick: (char: string) => void,
      ) => <EmojiSuggest query={query} matches={matches} sel={sel} onHover={onHover} onPick={onPick} />,
      src: emojiSrc,
    }),
    [],
  );

  const addFriend = useCallback(async () => {
    if (!profile) return;
    setFriendState("…");
    try {
      const res = await fetch("/api/friends/request", {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ username: profile.username }),
      });
      const data = await res.json().catch(() => ({}));
      setFriendState(res.ok ? "Request sent" : data.error || "Failed");
      if (res.ok) refreshFriends();
    } catch {
      setFriendState("Failed");
    }
  }, [profile, authHeaders, refreshFriends]);

  const startEditing = useCallback((m: ChatMessage) => {
    setReplyingTo(null);
    setEditingId(m.id);
  }, []);

  const cancelEditing = useCallback(() => {
    setEditingId(null);
  }, []);

  const saveEdit = useCallback(
    async (id: number, draft: string) => {
      const content = draft.trim();
      const original = messagesRef.current.find((m) => m.id === id);
      if (!original) return;
      if (content === original.content) {
        cancelEditing();
        return;
      }
      const hasAttachment =
        !!original.imageUrl ||
        !!original.trackShareJson ||
        !!original.sharedPlaylistId ||
        !!original.partyInviteJson;
      if (!content && !hasAttachment) return;

      cancelEditing();
      // Optimistic: the socket echo confirms it, and a failure restores the
      // original text below.
      setMessages((prev) =>
        prev.map((m) =>
          m.id === id
            ? { ...m, content, editedAt: new Date().toISOString() }
            : m,
        ),
      );
      try {
        const res = await fetch(`/api/chat/messages/${id}`, {
          method: "PATCH",
          headers: { ...authHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({ content }),
        });
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          setError(body.error || "Couldn't edit that message.");
          setMessages((prev) =>
            prev.map((m) => (m.id === id ? { ...m, ...original } : m)),
          );
        }
      } catch {
        setError("Couldn't edit that message.");
        setMessages((prev) =>
          prev.map((m) => (m.id === id ? { ...m, ...original } : m)),
        );
      }
    },
    [authHeaders, cancelEditing],
  );

  const deleteMessage = useCallback(
    async (id: number) => {
      setMessages((prev) => prev.filter((m) => m.id !== id));
      try {
        await fetch(`/api/chat/messages/${id}`, {
          method: "DELETE",
          headers: authHeaders,
        });
      } catch {
        
      }
    },
    [authHeaders],
  );

  // Fire-and-forget helper for the one-shot staff posts below (a report, a
  // role change): it flashes the server's error and answers whether it
  // worked. ProfileModPanel carries its own so it needs nothing from here.
  const modPost = useCallback(
    async (path: string, body: Record<string, unknown>) => {
      try {
        const res = await fetch(path, {
          method: "POST",
          headers: { ...authHeaders, "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) flash(data.error || "Action failed");
        return res.ok;
      } catch {
        flash("Action failed");
        return false;
      }
    },
    [authHeaders, flash],
  );

  const reportMessage = useCallback(
    async (messageId: number) => {
      const picked = await choiceDialog({
        title: "Report message",
        message: "What's wrong with it? Moderators see the surrounding messages too.",
        options: REPORT_CATEGORY_OPTIONS,
        confirmText: "Report",
      });
      if (!picked) return;
      // The category is the report; the note is optional, so someone who is
      // upset or unsure isn't blocked on writing an explanation.
      const ok = await modPost("/api/mod/report", {
        messageId,
        category: picked.value,
        reason: picked.text || REPORT_CATEGORY_LABELS[picked.value] || "Reported",
      });
      if (ok) flash("Reported. Thanks — a moderator will look at this.");
    },
    [modPost, flash],
  );

  const respondFriend = useCallback(
    async (id: number, accept: boolean) => {
      const entry = incoming.find((f) => f.id === id);
      setIncoming((prev) => prev.filter((f) => f.id !== id));
      if (accept && entry)
        setFriends((prev) =>
          prev.some((f) => f.id === id) ? prev : [...prev, entry],
        );
      try {
        await fetch("/api/friends/respond", {
          method: "POST",
          headers: { ...authHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({ id, accept }),
        });
      } catch {
        
      }
    },
    [authHeaders, incoming],
  );

  /**
   * Unfriend, or take back a request you sent. Both are the same delete on the
   * server, so both go through here — keyed by the other user's id, since the
   * profile card only ever has that and not the friendship row id.
   */
  const removeFriend = useCallback(
    async (userId: string, name: string, pending = false) => {
      const ok = await confirmDialog({
        title: pending ? `Cancel request to ${name}?` : `Remove ${name}?`,
        message: pending
          ? "They won't see the request any more. You can send another one later."
          : "You'll both stop being friends, and you'll need a new request to undo it.",
        confirmText: pending ? "Cancel request" : "Remove",
        danger: true,
      });
      if (!ok) return;
      // Drop from every list optimistically: the same user id can only ever be
      // in one of them, so this is cheaper than working out which.
      setFriends((prev) => prev.filter((f) => f.user.id !== userId));
      setOutgoing((prev) => prev.filter((f) => f.user.id !== userId));
      setIncoming((prev) => prev.filter((f) => f.user.id !== userId));
      try {
        const res = await fetch("/api/friends/remove", {
          method: "POST",
          headers: { ...authHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({ userId }),
        });
        if (!res.ok) throw new Error("failed");
      } catch {
        setError("Couldn't remove that friend.");
        // Put the lists back the way the server actually has them.
        refreshFriends();
      }
    },
    [authHeaders, refreshFriends],
  );

  const toggleUserRole = useCallback(
    async (role: Role, assign: boolean) => {
      if (!profile) return;
      
      setProfileRoles((prev) =>
        assign
          ? prev.some((r) => r.id === role.id)
            ? prev
            : [...prev, role]
          : prev.filter((r) => r.id !== role.id),
      );
      // The server refuses roles the actor can't grant and targets they
      // don't outrank. Without the revert the card keeps showing a change
      // that never happened.
      const ok = await modPost(
        `/api/roles/${role.id}/${assign ? "assign" : "unassign"}`,
        { userId: profile.id },
      );
      if (!ok) {
        setProfileRoles((prev) =>
          assign
            ? prev.filter((r) => r.id !== role.id)
            : prev.some((r) => r.id === role.id)
              ? prev
              : [...prev, role],
        );
        return;
      }
      try {
        const cRes = await fetch("/api/roles/colors", { headers: authHeaders });
        if (cRes.ok) setRoleColors(await cRes.json());
      } catch {

      }
    },
    [profile, authHeaders, modPost],
  );

  const addChannel = useCallback((ch: ChatChannel) => {
    setChannels((prev) =>
      prev.some((c) => c.name === ch.name) ? prev : [...prev, ch],
    );
    if (ch.kind !== "voice") setActive(ch.name);
  }, []);

  const isChannelManager = can(myPerms, PERMISSIONS.MANAGE_CHANNELS);
  const isOwner = can(myPerms, PERMISSIONS.ADMINISTRATOR);

  const toggleCreateChannel = useCallback(() => {
    setCreating((v) => !v);
    if (
      can(myPerms, PERMISSIONS.MANAGE_CHANNELS) &&
      allRoles.length === 0
    )
      fetch("/api/roles", { headers: authHeaders })
        .then((r) => (r.ok ? r.json() : []))
        .then(setAllRoles)
        .catch(() => {});
  }, [myPerms, allRoles.length, authHeaders]);

  const toggleCat = useCallback((id: number) => {
    setCollapsedCats((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const createCategory = useCallback(async () => {
    const name = (
      await promptDialog({
        title: "New category",
        placeholder: "Category name",
        confirmText: "Create",
      })
    )?.trim();
    if (!name) return;
    try {
      const res = await fetch("/api/chat/categories", {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      if (res.ok) {
        const cat: Category = await res.json();
        setCategories((prev) => [...prev, cat]);
      }
    } catch {
      
    }
  }, [authHeaders]);

  const markRead = useCallback((names: string[]) => {
    const keys = names.map((n) => `ch:${n}`);
    setUnread((u) => {
      if (!keys.some((k) => u[k])) return u;
      const next = { ...u };
      for (const k of keys) next[k] = 0;
      return next;
    });
    setActivity((s) => {
      if (!keys.some((k) => s.has(k))) return s;
      const next = new Set(s);
      for (const k of keys) next.delete(k);
      return next;
    });
  }, []);

  const toggleMute = useCallback((name: string) => {
    const cur = readSettings().mutedChannels;
    patchSettings({
      mutedChannels: cur.includes(name)
        ? cur.filter((n) => n !== name)
        : [...cur, name],
    });
  }, []);

  const openChannelSettings = useCallback(
    (ch: ChatChannel) => {
      setSettingsChannel(ch);
      if (allRoles.length === 0)
        fetch("/api/roles", { headers: authHeaders })
          .then((r) => (r.ok ? r.json() : []))
          .then(setAllRoles)
          .catch(() => {});
    },
    [allRoles.length, authHeaders],
  );

  const patchChannel = useCallback((patch: Partial<ChannelLike>, name: string) => {
    setChannels((prev) => prev.map((c) => (c.name === name ? { ...c, ...patch } : c)));
  }, []);

  const dropChannel = useCallback((name: string) => {
    setChannels((prev) => prev.filter((c) => c.name !== name));
    setActive((cur) => (cur === name ? null : cur));
  }, []);

  const deleteChannel = useCallback(
    async (name: string) => {
      const ok = await confirmDialog({
        title: "Delete channel",
        message: `Delete #${name}? This removes all its messages.`,
        confirmText: "Delete",
        danger: true,
      });
      if (!ok) return;
      const res = await fetch(`/api/chat/channels/${encodeURIComponent(name)}`, {
        method: "DELETE",
        headers: authHeaders,
      });
      if (res.ok) dropChannel(name);
      // The server refuses the audit-log and chat-log channels with a 409.
      else
        setError(
          (await res.json().catch(() => ({}))).error ||
            "Couldn't delete the channel",
        );
    },
    [authHeaders, dropChannel],
  );

  const renameCategory = useCallback(
    async (cat: Category) => {
      const name = (
        await promptDialog({
          title: "Rename category",
          defaultValue: cat.name,
          confirmText: "Rename",
        })
      )
        ?.trim()
        .slice(0, 32);
      if (!name || name === cat.name) return;
      setCategories((prev) =>
        prev.map((c) => (c.id === cat.id ? { ...c, name } : c)),
      );
      const res = await fetch(`/api/chat/categories/${cat.id}`, {
        method: "PATCH",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      }).catch(() => null);
      if (!res?.ok) {
        setCategories((prev) =>
          prev.map((c) => (c.id === cat.id ? { ...c, name: cat.name } : c)),
        );
        setError("Couldn't rename the category");
      }
    },
    [authHeaders],
  );

  const deleteCategory = useCallback(
    async (cat: Category) => {
      const ok = await confirmDialog({
        title: "Delete category",
        message: `Delete category "${cat.name}"? Its channels become uncategorized.`,
        confirmText: "Delete",
        danger: true,
      });
      if (!ok) return;
      setCategories((prev) => prev.filter((c) => c.id !== cat.id));
      setChannels((prev) =>
        prev.map((c) =>
          c.categoryId === cat.id ? { ...c, categoryId: null } : c,
        ),
      );
      try {
        await fetch(`/api/chat/categories/${cat.id}`, {
          method: "DELETE",
          headers: authHeaders,
        });
      } catch {
        
      }
    },
    [authHeaders],
  );

  
  const moveChannelTo = useCallback(
    (name: string, categoryId: number | null, beforeName: string | null) => {
      setChannels((prev) => {
        const moving = prev.find((c) => c.name === name);
        if (!moving) return prev;
        const rest = prev.filter((c) => c.name !== name);
        const updated = { ...moving, categoryId };
        let at = rest.length;
        if (beforeName) {
          const i = rest.findIndex((c) => c.name === beforeName);
          if (i >= 0) at = i;
        }
        rest.splice(at, 0, updated);
        const renum = rest.map((c, i) => ({ ...c, position: i }));
        fetch("/api/chat/channels/reorder", {
          method: "POST",
          headers: { ...authHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({
            items: renum.map((c) => ({
              name: c.name,
              categoryId: c.categoryId ?? null,
              position: c.position,
            })),
          }),
        }).catch(() => {});
        return renum;
      });
    },
    [authHeaders],
  );

  const moveCategoryBefore = useCallback(
    (id: number, beforeId: number | null) => {
      setCategories((prev) => {
        const moving = prev.find((c) => c.id === id);
        if (!moving) return prev;
        const rest = prev.filter((c) => c.id !== id);
        let at = rest.length;
        if (beforeId != null) {
          const i = rest.findIndex((c) => c.id === beforeId);
          if (i >= 0) at = i;
        }
        rest.splice(at, 0, moving);
        const renum = rest.map((c, i) => ({ ...c, position: i }));
        fetch("/api/chat/categories/reorder", {
          method: "POST",
          headers: { ...authHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({
            items: renum.map((c) => ({ id: c.id, position: c.position })),
          }),
        }).catch(() => {});
        return renum;
      });
    },
    [authHeaders],
  );

  
  const profileIsFriend =
    !!profile && friends.some((f) => f.user.id === profile.id);
  const profileOutgoing =
    !!profile && outgoing.some((f) => f.user.id === profile.id);
  const profileIncoming = profile
    ? incoming.find((f) => f.user.id === profile.id)
    : undefined;
  const profileIsBlocked =
    !!profile && blocked.some((b) => b.user.id === profile.id);

  const meId = me?.id;
  const canManageMessages = can(myPerms, PERMISSIONS.MANAGE_MESSAGES);
  const canManagePolls = can(myPerms, PERMISSIONS.MANAGE_POLLS);

  // The rows and the members pane are memoised, so whatever they are handed has
  // to keep its identity from render to render. These handlers close over state
  // that changes constantly (selection, permissions, the member list), so the
  // rows get one fixed wrapper per action that always calls the current version.
  const liveActions: MessageActions = {
    openProfile,
    openMenu: (id, x, y) => setMsgMenu({ id, x, y }),
    openReactionPicker,
    closeReactionPicker: () => setReactingTo(null),
    reply: setReplyingTo,
    toggleGifFav,
    startEditing,
    cancelEditing,
    saveEdit,
    report: reportMessage,
    remove: deleteMessage,
    toggleReaction,
    openPlay: (matchId: string, join = false) => {
      setPlayMatch(join ? null : matchId);
      setPlayJoin(join ? matchId : null);
      setPlayCode(null);
      setPlayOpen(true);
      setThreadRoom(null);
      setMobileShowList(false);
    },
    openThread: (room: string, closed: boolean) => setThreadRoom({ room, closed }),
    scrollTo: scrollToMessage,
    openImage: setLightboxUrl,
    playTrack: playSharedTrack,
    toggleTrackMenu: (t) => {
      ensureShareDataLoaded();
      setTrackAddMenu((prev) => (prev?.id === t.id ? null : t));
    },
    addTrackToPlaylist: addSharedTrackToPlaylist,
    newPlaylistWithTrack: newPlaylistWithSharedTrack,
    savePlaylist: saveSharedPlaylist,
    joinParty,
  };
  const actionsRef = useRef(liveActions);
  useLayoutEffect(() => {
    actionsRef.current = liveActions;
  });
  const messageActions = useMemo<MessageActions>(
    () => ({
      openProfile: (u) => actionsRef.current.openProfile(u),
      openMenu: (id, x, y) => actionsRef.current.openMenu(id, x, y),
      openReactionPicker: (id) => actionsRef.current.openReactionPicker(id),
      closeReactionPicker: () => actionsRef.current.closeReactionPicker(),
      reply: (m) => actionsRef.current.reply(m),
      toggleGifFav: (fav) => actionsRef.current.toggleGifFav(fav),
      startEditing: (m) => actionsRef.current.startEditing(m),
      cancelEditing: () => actionsRef.current.cancelEditing(),
      saveEdit: (id, draft) => actionsRef.current.saveEdit(id, draft),
      report: (id) => actionsRef.current.report(id),
      remove: (id) => actionsRef.current.remove(id),
      toggleReaction: (id, emoji) => actionsRef.current.toggleReaction(id, emoji),
      scrollTo: (id) => actionsRef.current.scrollTo(id),
      openImage: (url) => actionsRef.current.openImage(url),
      playTrack: (t) => actionsRef.current.playTrack(t),
      toggleTrackMenu: (t) => actionsRef.current.toggleTrackMenu(t),
      addTrackToPlaylist: (id, t) => actionsRef.current.addTrackToPlaylist(id, t),
      newPlaylistWithTrack: (t) => actionsRef.current.newPlaylistWithTrack(t),
      savePlaylist: (id) => actionsRef.current.savePlaylist(id),
      joinParty: (id) => actionsRef.current.joinParty(id),
      openPlay: (id, join) => actionsRef.current.openPlay(id, join),
      openThread: (room, closed) => actionsRef.current.openThread(room, closed),
    }),
    [],
  );
  const closeMobileMembers = useCallback(() => setMobileMembersOpen(false), []);
  // The drawer is z-40 and the profile card z-30, so a card opened from the
  // drawer came up behind it. Stable (messageActions is), for the sidebar memo.
  const openProfileFromMembers = useCallback(
    (username: string) => {
      setMobileMembersOpen(false);
      messageActions.openProfile(username);
    },
    [messageActions],
  );

  // Built here rather than inline in the JSX so a keystroke, a typing
  // indicator or a presence change reuses the same elements and React skips
  // the whole list. Only what a row actually shows is a dependency.
  const messageRows = useMemo(
    () =>
      renderItems.flatMap((item) => {
        if (item.kind === "hidden") {
          const n = item.ids.length;
          return (
            <button
              key={`hidden-${item.ids[0]}`}
              onClick={() =>
                setRevealedBlocked((prev) => {
                  const next = new Set(prev);
                  for (const id of item.ids) next.add(id);
                  return next;
                })
              }
              className="mt-4 flex w-full items-center gap-2 rounded-md px-3 py-1.5 text-left text-xs text-(--text-muted) transition-colors hover:bg-(--bg-1) hover:text-(--text)"
            >
              <EyeOff size={13} className="shrink-0" />
              <span>
                {n} blocked {n === 1 ? "message" : "messages"} hidden —{" "}
                <span className="font-medium text-(--text)">
                  click to reveal
                </span>
              </span>
            </button>
          );
        }
        const m = item.m;
        if (m.filtered) {
          return (
            <div
              key={m.id}
              className="mt-2 rounded-md border border-rose-500/30 bg-rose-500/10 px-3 py-1.5 text-xs text-rose-300"
            >
              <span className="font-semibold">@{m.username}</span>{" "}
              {m.filtered.action === "censor"
                ? "sent a message the word filter starred out"
                : m.filtered.action === "flag"
                  ? "sent a message the word filter flagged"
                  : "tried to send a message the word filter blocked"}{" "}
              (<span className="font-mono">{m.filtered.word}</span>):{" "}
              <span className="text-(--text)">{m.content}</span>
              <span className="ml-1 text-[10px] text-(--text-muted)">· only staff see this</span>
            </div>
          );
        }
        if (m.privateCheck) {
          return (
            <div key={m.id} className="mt-2">
              <p className="text-xs text-(--text-muted)">
                <span className="font-mono">{m.content}</span>
                <span className="ml-1 text-[10px]">· only you see this</span>
              </p>
              <LinkCheckCard card={m.privateCheck} />
            </div>
          );
        }
        const repliedTo =
          m.replyToId != null ? byId.get(m.replyToId) : undefined;
        // An authorised @everyone highlights for everyone but its sender.
        // mentionsMe only reads the text, so it deliberately can't see this
        // — the flag is the server's word for it.
        const pingsMe =
          mentionsMe(m.content) ||
          ((!!m.mentionsEveryone || (!!m.mentionsStaff && hasModAccess)) &&
            m.fromUserId !== meId) ||
          // `repliedTo != null` matters: before /api/auth/me returns, meId is
          // undefined, and undefined === undefined would light up every reply row.
          // ponytail: parent must be in the loaded window; replies to older
          // messages stay plain. Stamp reply_to_user_id server-side if that matters.
          (repliedTo != null && repliedTo.fromUserId === meId && m.fromUserId !== meId);
        const gifFavId = m.imageUrl ? giphyIdFromUrl(m.imageUrl) : null;
        const meta = userMeta[m.fromUserId];
        const isMine = m.fromUserId === meId;
        // A divider wherever the calendar day changes (and above the oldest
        // message loaded), so a quiet channel's messages don't all read as
        // today's.
        const newDay = startsNewDay(item.prev?.sentAt, m.sentAt);
        const row = (
          <MessageRow
            key={m.id}
            m={m}
            grouped={!newDay && isGrouped(item.prev, m)}
            replyUsername={repliedTo?.username}
            replyContent={repliedTo?.content}
            pingsMe={pingsMe}
            highlighted={jumpHighlightId === m.id}
            isMine={isMine}
            canDelete={isMine || canManageMessages}
            canManagePoll={isMine || canManagePolls}
            avatarSrc={meta ? `${meta.avatarUrl}?v=${meta.v}` : m.avatarUrl}
            display={meta?.display}
            roleColor={view === "channels" ? roleColors[m.fromUserId] : undefined}
            metaBadges={meta?.badges}
            gifFavId={gifFavId}
            gifFaved={!!gifFavId && gifFavIds.has(gifFavId)}
            editing={editingId === m.id}
            pickerOpen={reactingTo === m.id}
            usernames={m.content?.includes("@") ? usernameSet : NO_USERNAMES}
            pollRefreshKey={m.pollId ? (pollRefresh[m.pollId] ?? 0) : 0}
            savedShare={!!m.sharedPlaylistId && savedPlaylistShares.has(m.sharedPlaylistId)}
            trackAddMenu={m.trackShareJson ? trackAddMenu : null}
            sharePlaylists={m.trackShareJson && trackAddMenu ? sharePlaylists : NO_PLAYLISTS}
            meId={meId}
            reactorMeta={m.reactions?.length ? userMeta : NO_META}
            authHeaders={authHeaders}
            actions={messageActions}
          />
        );
        return newDay
          ? [
              <div
                key={`day-${m.id}`}
                role="separator"
                className="mt-4 flex items-center gap-3 px-1 text-[10px] font-semibold uppercase tracking-wide text-(--text-muted)"
              >
                <span className="h-px flex-1 bg-(--border-4)" />
                <span>{dayLabel(m.sentAt)}</span>
                <span className="h-px flex-1 bg-(--border-4)" />
              </div>,
              row,
            ]
          : row;
      }),
    [
      renderItems,
      byId,
      meId,
      mentionsMe,
      hasModAccess,
      jumpHighlightId,
      userMeta,
      view,
      roleColors,
      canManageMessages,
      canManagePolls,
      gifFavIds,
      editingId,
      reactingTo,
      usernameSet,
      pollRefresh,
      savedPlaylistShares,
      trackAddMenu,
      sharePlaylists,
      authHeaders,
      messageActions,
    ],
  );

  
  if (!token) return null;
  if (chatBan?.banned) {
    return (
      <ChatBanScreen
        reason={chatBan.reason}
        until={chatBan.until}
        appealable={chatBan.appealable}
      />
    );
  }

  // On a phone the channel list is hidden while a channel is open, and mute
  // and hang-up went with it, so the bar follows the pane on screen. One copy
  // at a time: each mounted one attaches its own <video> to every screen share.
  const voiceBarInMain = isMobile && !mobileShowList;
  const voiceBar = (
    <VoiceConnectedBar
      voice={voice}
      onLeave={hangUp}
      roomLabel={
        voice.kind === "channel" ? `# ${voice.room}` : (voice.room ?? undefined)
      }
    />
  );

  return (
    <div ref={chatRootRef} className="relative flex h-full w-full bg-(--bg) text-(--text)">
      {}
      <aside
        className={`flex w-60 shrink-0 flex-col border-r border-(--border-4) bg-(--bg-1) ${
          isMobile ? (mobileShowList ? "!w-full" : "hidden") : ""
        }`}
      >
        {}
        <NetworkPicker
          network={network}
          onChange={(n) => {
            setNetwork(n);
            if (n !== "vortex") onNetworkChange?.(n);
            setShowNetworkMenu(false);
          }}
          open={showNetworkMenu}
          onToggle={() => setShowNetworkMenu((v) => !v)}
        />
        {}
        <div className="flex shrink-0 flex-col gap-0.5 border-b border-(--border-4) p-2">
          <button
            onClick={() => setView("dms")}
            className={`flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-xs font-medium transition-colors ${
              view === "dms"
                ? "bg-(--bg-3) text-(--bright-text)"
                : "text-(--text-muted) hover:bg-(--bg-2)"
            }`}
          >
            <MessageSquare size={15} className="shrink-0" />
            <span className="flex-1 text-left">Direct Messages</span>
            {dmUnread + dmRequestCount > 0 && (
              <span className={`${COUNT_BADGE} shrink-0`}>{dmUnread + dmRequestCount}</span>
            )}
          </button>
          <button
            onClick={() => setView("channels")}
            className={`flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-xs font-medium transition-colors ${
              view === "channels"
                ? "bg-(--bg-3) text-(--bright-text)"
                : "text-(--text-muted) hover:bg-(--bg-2)"
            }`}
          >
            <Hash size={15} className="shrink-0" />
            <span className="flex-1 text-left">Channels</span>
            {channelUnreadTotal > 0 ? (
              <span className="shrink-0 rounded-full bg-rose-500 px-1.5 py-0.5 text-[10px] font-bold leading-none text-white">
                {channelUnreadTotal}
              </span>
            ) : [...activity].some((k) => !muted.has(k.slice(3))) ? (
              <span className="h-2 w-2 shrink-0 rounded-full bg-(--bright-text)" />
            ) : null}
          </button>

          <button
            onClick={() => setView("friends")}
            className={`flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-xs font-medium transition-colors ${
              view === "friends"
                ? "bg-(--bg-3) text-(--bright-text)"
                : "text-(--text-muted) hover:bg-(--bg-2)"
            }`}
          >
            <Users size={15} className="shrink-0" />
            <span className="flex-1 text-left">Friends</span>
            {incoming.length > 0 && (
              <span className="shrink-0 rounded-full bg-rose-500 px-1.5 py-0.5 text-[10px] font-bold leading-none text-white">
                {incoming.length}
              </span>
            )}
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-2">
          {view === "dms" && (
            <DmSidebar
              meId={me?.id}
              online={online}
              friends={dmFriends}
              requestsOpen={dmRequestsOpen}
              onOpenRequests={() => {
                setDmRequestsOpen(true);
                setActiveDm(null);
                setMobileShowList(false);
              }}
              onSelect={selectDm}
            />
          )}
          {view === "channels" && playAllowed && (
            <button
              type="button"
              onClick={() => {
                setPlayOpen(true);
                setPlayMatch(null);
                setPlayCode(null);
                setPlayJoin(null);
                setThreadRoom(null);
                setMobileShowList(false);
              }}
              className={`mb-2 flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-sm font-medium transition-colors ${
                showPlay ? "bg-(--bg-3) text-(--bright-text)" : "text-(--text) hover:bg-(--bg-2) hover:text-(--bright-text)"
              }`}
            >
              <Dices size={16} className="shrink-0 text-(--accent)" />
              Playables
            </button>
          )}
          {view === "channels" &&
            (() => {
              const renderRow = (ch: ChatChannel) => {
                const isActive = ch.name === active && !showPlay;
                // Keeps the hover look while this row's menu is open, like Discord.
                const menuOpen = navMenu?.channel === ch.name;
                const openMenu = (e: React.MouseEvent) => {
                  if (e.shiftKey) return;
                  e.preventDefault();
                  setNavMenu({ channel: ch.name, x: e.clientX, y: e.clientY });
                };
                if (ch.kind === "voice") {
                  const connectedHere = voice.room === ch.name;
                  const roster = connectedHere
                    ? voice.participants.map((p) => ({
                        userId: p.id,
                        username: p.username,
                        pfp: p.avatar,
                        speaking: p.speaking,
                        muted: p.muted,
                        serverMuted: p.serverMuted,
                      }))
                    : (voiceRooms[ch.name] ?? []).map((p) => ({
                        ...p,
                        speaking: false,
                        muted: !!p.serverMuted,
                        serverMuted: !!p.serverMuted,
                      }));
                  return (
                    <div
                      key={ch.name}
                      draggable={isChannelManager}
                      onDragStart={() => {
                        dragChannel.current = ch.name;
                        dragCategory.current = null;
                      }}
                      onDragOver={
                        isChannelManager ? (e) => e.preventDefault() : undefined
                      }
                      onDrop={
                        isChannelManager
                          ? (e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              if (
                                dragChannel.current &&
                                dragChannel.current !== ch.name
                              )
                                moveChannelTo(
                                  dragChannel.current,
                                  ch.categoryId ?? null,
                                  ch.name,
                                );
                              dragChannel.current = null;
                            }
                          : undefined
                      }
                      className="group/ch mb-0.5"
                    >
                      <div className="relative" onContextMenu={openMenu}>
                        <button
                          onClick={() => {
                            if (!connectedHere) void voice.join("channel", ch.name);
                          }}
                          className={`flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-sm transition-colors touch:pr-9 ${
                            connectedHere
                              ? "bg-(--bg-3) text-(--bright-text)"
                              : menuOpen
                                ? "bg-(--bg-2) text-(--text)"
                                : "text-(--text-muted) hover:bg-(--bg-2) hover:text-(--text)"
                          }`}
                        >
                          <Volume2 size={15} className="shrink-0" />
                          <span className="flex-1 truncate text-left">{ch.name}</span>
                          {ch.locked && (
                            <Lock size={12} className="shrink-0" aria-label="Managers only" />
                          )}
                        </button>
                        <button
                          onClick={openMenu}
                          aria-label="Channel options"
                          title="Channel options"
                          className={`absolute right-0 top-0 h-8 w-8 items-center justify-center rounded-lg text-(--text-muted) hover:bg-(--bg-3) hover:text-(--bright-text) transition-colors ${
                            menuOpen ? "flex" : "hidden group-hover/ch:flex touch:flex"
                          }`}
                        >
                          <MoreHorizontal size={16} />
                        </button>
                      </div>
                      {roster.length > 0 && (
                        <div className="ml-6 mt-1 space-y-0.5 pb-0.5">
                          {roster.map((p) => {
                            // Per-user volume lives in this menu, and a
                            // right-click was the only way in.
                            const openVoiceMenu =
                              connectedHere && me && p.userId !== me.id
                                ? (e: React.MouseEvent) => {
                                    if (e.shiftKey) return;
                                    e.preventDefault();
                                    setVoiceMenu({ userId: p.userId, x: e.clientX, y: e.clientY });
                                  }
                                : undefined;
                            return (
                            <div
                              key={p.userId}
                              onContextMenu={openVoiceMenu}
                              onClick={openVoiceMenu}
                              className={`group/vp flex items-center gap-1.5 rounded-md px-2 py-0.5 text-xs text-(--text-muted) ${
                                openVoiceMenu ? "cursor-pointer transition-colors hover:bg-(--bg-2) hover:text-(--text)" : ""
                              }`}
                            >
                              <span
                                className={`h-4 w-4 shrink-0 rounded-full ${
                                  p.speaking ? "ring-2 ring-(--accent) ring-offset-1 ring-offset-(--bg-1)" : ""
                                }`}
                              >
                                {p.pfp ? (
                                  <img src={mediaUrl(p.pfp)} decoding="async" loading="lazy" alt="" className="h-4 w-4 rounded-full object-cover" />
                                ) : (
                                  <span className="block h-4 w-4 rounded-full bg-(--bg-3)" />
                                )}
                              </span>
                              <span className="flex-1 truncate">{p.username}</span>
                              {p.muted && (
                                <MicOff
                                  size={12}
                                  className={p.serverMuted ? "shrink-0 text-rose-400" : "shrink-0"}
                                  aria-label={p.serverMuted ? "Muted by a moderator" : "Muted"}
                                />
                              )}
                              {me && p.userId !== me.id && (canVoiceMute || canVoiceDisconnect) && (
                                <div className="opacity-0 transition-opacity group-hover/vp:opacity-100 focus-within:opacity-100 touch:opacity-100">
                                  <VoiceModMenu
                                    userId={p.userId}
                                    username={p.username}
                                    canMute={canVoiceMute}
                                    canDisconnect={canVoiceDisconnect}
                                    serverMuted={p.serverMuted}
                                    compact
                                  />
                                </div>
                              )}
                            </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                }
                return (
                  <div
                    key={ch.name}
                    draggable={isChannelManager}
                    onDragStart={() => {
                      dragChannel.current = ch.name;
                      dragCategory.current = null;
                    }}
                    onDragOver={
                      isChannelManager ? (e) => e.preventDefault() : undefined
                    }
                    onDrop={
                      isChannelManager
                        ? (e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            if (
                              dragChannel.current &&
                              dragChannel.current !== ch.name
                            )
                              moveChannelTo(
                                dragChannel.current,
                                ch.categoryId ?? null,
                                ch.name,
                              );
                            dragChannel.current = null;
                          }
                        : undefined
                    }
                    onContextMenu={openMenu}
                    className="group/ch relative"
                  >
                    <button
                      onClick={() => {
                        setActive(ch.name);
                        setPlayOpen(false);
                        setMobileShowList(false);
                      }}
                      className={`mb-0.5 flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-sm transition-colors ${
                        isActive
                          ? "bg-(--bg-3) text-(--bright-text)"
                          : menuOpen
                            ? "bg-(--bg-2) text-(--text)"
                            : "text-(--text-muted) hover:bg-(--bg-2) hover:text-(--text)"
                      } ${muted.has(ch.name) && !isActive ? "opacity-50" : ""} ${
                        // Room for the "..." button, or it sits on the unread badge.
                        menuOpen ? "pr-9" : "group-hover/ch:pr-9 touch:pr-9"
                      }`}
                    >
                      {ch.kind === "casino" ? (
                        <Dices size={15} className="shrink-0" />
                      ) : ch.viewRoleIds && ch.viewRoleIds.length > 0 ? (
                        <Lock size={14} className="shrink-0" />
                      ) : ch.postRoleIds && ch.postRoleIds.length > 0 ? (
                        <Megaphone size={14} className="shrink-0" />
                      ) : (
                        <Hash size={15} className="shrink-0" />
                      )}
                      <span className="flex-1 truncate text-left">{ch.name}</span>
                      {unread[`ch:${ch.name}`] > 0 ? (
                        <span className="ml-1 shrink-0 rounded-full bg-rose-500 px-1.5 py-0.5 text-center text-[10px] font-bold leading-none text-white">
                          {unread[`ch:${ch.name}`]}
                        </span>
                      ) : activity.has(`ch:${ch.name}`) && !muted.has(ch.name) ? (
                        <span className="ml-1 h-2 w-2 shrink-0 rounded-full bg-(--bright-text)" />
                      ) : null}
                    </button>
                    {/* For everyone, not a manager-only gear: mute and mark as
                        read were reachable by right-click alone. It opens that
                        same menu, where "Edit channel" is the first staff item. */}
                    <button
                      onClick={openMenu}
                      aria-label="Channel options"
                      title="Channel options"
                      className={`absolute right-0 top-0 h-8 w-8 items-center justify-center rounded-lg text-(--text-muted) hover:bg-(--bg-3) hover:text-(--bright-text) transition-colors ${
                        menuOpen ? "flex" : "hidden group-hover/ch:flex touch:flex"
                      }`}
                    >
                      <MoreHorizontal size={16} />
                    </button>
                  </div>
                );
              };

              const uncategorized = channels.filter(
                (c) => c.categoryId == null,
              );
              const cats = [...categories].sort(
                (a, b) => a.position - b.position,
              );
              return (
                <>
                  {}
                  {isChannelManager && (
                    <div className="mb-1 flex gap-1">
                      <button
                        onClick={toggleCreateChannel}
                        className="flex flex-1 items-center justify-center gap-1.5 rounded-md border border-dashed border-(--border-4) py-1.5 text-xs font-medium text-(--text-muted) hover:border-(--text-muted) hover:text-(--bright-text)"
                      >
                        <Plus size={13} /> Channel
                      </button>
                      <button
                        onClick={createCategory}
                        title="Create category"
                        className="flex items-center justify-center rounded-md border border-dashed border-(--border-4) px-2 text-(--text-muted) hover:border-(--text-muted) hover:text-(--bright-text)"
                      >
                        <FolderPlus size={14} />
                      </button>
                    </div>
                  )}

                  {}
                  <div
                    onDragOver={
                      isChannelManager ? (e) => e.preventDefault() : undefined
                    }
                    onDrop={
                      isChannelManager
                        ? (e) => {
                            e.preventDefault();
                            if (dragChannel.current)
                              moveChannelTo(dragChannel.current, null, null);
                            dragChannel.current = null;
                          }
                        : undefined
                    }
                  >
                    {uncategorized.map(renderRow)}
                  </div>

                  {cats.map((cat) => {
                    const chans = channels.filter(
                      (c) => c.categoryId === cat.id,
                    );
                    const collapsed = collapsedCats.has(cat.id);
                    return (
                      <div
                        key={cat.id}
                        onDragOver={
                          isChannelManager
                            ? (e) => e.preventDefault()
                            : undefined
                        }
                        onDrop={
                          isChannelManager
                            ? (e) => {
                                e.preventDefault();
                                if (dragChannel.current) {
                                  moveChannelTo(
                                    dragChannel.current,
                                    cat.id,
                                    null,
                                  );
                                  dragChannel.current = null;
                                } else if (
                                  dragCategory.current != null &&
                                  dragCategory.current !== cat.id
                                ) {
                                  moveCategoryBefore(
                                    dragCategory.current,
                                    cat.id,
                                  );
                                  dragCategory.current = null;
                                }
                              }
                            : undefined
                        }
                      >
                        <div
                          draggable={isChannelManager}
                          onDragStart={() => {
                            dragCategory.current = cat.id;
                            dragChannel.current = null;
                          }}
                          onContextMenu={(e) => {
                            if (e.shiftKey) return;
                            e.preventDefault();
                            setNavMenu({ category: cat.id, x: e.clientX, y: e.clientY });
                          }}
                          className={`group/cat flex items-center gap-1 px-1 pb-1 pt-3 text-[10px] font-semibold uppercase tracking-wide ${
                            navMenu?.category === cat.id ? "text-(--text)" : "text-(--text-muted)"
                          }`}
                        >
                          <button
                            onClick={() => toggleCat(cat.id)}
                            className="flex flex-1 items-center gap-1 hover:text-(--text)"
                          >
                            {collapsed ? (
                              <ChevronRight size={11} />
                            ) : (
                              <ChevronDown size={11} />
                            )}
                            <span className="truncate">{cat.name}</span>
                          </button>
                          {/* The header's menu was right-click only and its
                              delete hover only: nothing a finger could reach.
                              The negative margins sit this in the header's own
                              padding, clear of the first channel's button, and
                              in line with the channel buttons below. */}
                          <button
                            type="button"
                            onClick={(e) => {
                              const r = e.currentTarget.getBoundingClientRect();
                              setNavMenu({ category: cat.id, x: r.left, y: r.bottom });
                            }}
                            aria-label="Category options"
                            title="Category options"
                            className="hidden touch:flex -mb-1 -mr-1 -mt-2 h-8 w-8 shrink-0 items-center justify-center rounded-lg text-(--text-muted) hover:bg-(--bg-3) hover:text-(--bright-text) transition-colors"
                          >
                            <MoreHorizontal size={16} />
                          </button>
                          {isChannelManager && (
                            <button
                              onClick={() => deleteCategory(cat)}
                              title="Delete category"
                              className="hidden rounded p-0.5 hover:bg-(--bg-3) hover:text-rose-400 group-hover/cat:block"
                            >
                              <Trash2 size={12} />
                            </button>
                          )}
                        </div>
                        {!collapsed && chans.map(renderRow)}
                      </div>
                    );
                  })}

                  {channels.length === 0 && (
                    <p className="px-2 py-3 text-xs text-(--text-muted)">
                      No channels yet.
                    </p>
                  )}
                </>
              );
            })()}

          {view === "friends" && (
            <div className="flex flex-col gap-3">
              {/* Add by username */}
              <div>
                <div className="flex items-center gap-1.5">
                  <input
                    value={friendQuery}
                    onChange={(e) => {
                      setFriendQuery(e.target.value);
                      if (friendAddState) setFriendAddState("");
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") addFriendByName();
                    }}
                    placeholder="Add a friend by username"
                    className="h-8 min-w-0 flex-1 rounded-md bg-(--bg-3) px-2 text-xs text-(--bright-text) outline-none placeholder:text-(--text-muted)"
                  />
                  <button
                    onClick={addFriendByName}
                    disabled={!friendQuery.trim()}
                    className="flex h-8 shrink-0 items-center gap-1 rounded-md bg-(--accent) px-2.5 text-xs font-medium text-black disabled:opacity-40"
                  >
                    <UserPlus size={13} /> Add
                  </button>
                </div>
                {friendAddState && (
                  <p className="mt-1 px-1 text-[11px] text-(--text-muted)">
                    {friendAddState}
                  </p>
                )}
              </div>

              {/* Incoming requests */}
              {incoming.length > 0 && (
                <div>
                  <p className="mb-1 px-1 text-[10px] uppercase tracking-wide text-(--text-muted)">
                    Incoming ({incoming.length})
                  </p>
                  {incoming.map((f) => (
                    <div
                      key={f.id}
                      className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-(--bg-2)"
                    >
                      <img
                        src={mediaUrl(f.user.pfp)}
                        loading="lazy"
                        decoding="async"
                        alt=""
                        className="h-7 w-7 shrink-0 rounded-full object-cover"
                      />
                      <span className="min-w-0 flex-1 truncate text-(--text)">
                        {f.user.display || f.user.username}
                      </span>
                      <button
                        onClick={() => respondFriend(f.id, true)}
                        title="Accept"
                        className="rounded-md p-1.5 text-emerald-400 hover:bg-(--bg-3)"
                      >
                        <Check size={15} />
                      </button>
                      <button
                        onClick={() => respondFriend(f.id, false)}
                        title="Decline"
                        className="rounded-md p-1.5 text-(--text-muted) hover:bg-(--bg-3) hover:text-rose-400"
                      >
                        <X size={15} />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {/* Outgoing requests */}
              {outgoing.length > 0 && (
                <div>
                  <p className="mb-1 px-1 text-[10px] uppercase tracking-wide text-(--text-muted)">
                    Pending ({outgoing.length})
                  </p>
                  {outgoing.map((f) => (
                    <div
                      key={f.id}
                      className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-(--bg-2)"
                    >
                      <img
                        src={mediaUrl(f.user.pfp)}
                        loading="lazy"
                        decoding="async"
                        alt=""
                        className="h-7 w-7 shrink-0 rounded-full object-cover opacity-70"
                      />
                      <span className="min-w-0 flex-1 truncate text-(--text-muted)">
                        {f.user.display || f.user.username}
                      </span>
                      <button
                        onClick={() =>
                          removeFriend(
                            f.user.id,
                            f.user.display || f.user.username,
                            true,
                          )
                        }
                        title="Cancel request"
                        className="rounded-md p-1.5 text-(--text-muted) hover:bg-(--bg-3) hover:text-rose-400"
                      >
                        <X size={15} />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {/* Friends */}
              <div>
                <p className="mb-1 px-1 text-[10px] uppercase tracking-wide text-(--text-muted)">
                  Friends ({friends.length})
                </p>
                {friends.length === 0 ? (
                  <p className="px-1 py-2 text-xs text-(--text-muted)">
                    No friends yet. Add someone by username above.
                  </p>
                ) : (
                  friends.map((f) => (
                    <div
                      key={f.id}
                      className="group flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-(--bg-2)"
                    >
                      <button
                        onClick={() => openProfile(f.user.username)}
                        className="flex min-w-0 flex-1 items-center gap-2 text-left"
                      >
                        <img
                          src={mediaUrl(f.user.pfp)}
                          loading="lazy"
                          decoding="async"
                          alt=""
                          className="h-7 w-7 shrink-0 rounded-full object-cover"
                        />
                        <span className="flex min-w-0 flex-1 flex-col items-start">
                          <span className="w-full truncate text-(--text)">
                            {f.user.display || f.user.username}
                          </span>
                          <ActivityInline
                            userId={f.user.id}
                            sessionToken={token}
                          />
                        </span>
                      </button>
                      {dmCanMessage && (
                        <button
                          onClick={() => void messageUser(f.user.id)}
                          aria-label="Message"
                          title="Message"
                          className="rounded-md p-1.5 text-(--text-muted) opacity-0 transition-opacity hover:bg-(--bg-3) hover:text-(--bright-text) group-hover:opacity-100 touch:opacity-100"
                        >
                          <MessageSquare size={14} />
                        </button>
                      )}
                      <button
                        onClick={() =>
                          removeFriend(
                            f.user.id,
                            f.user.display || f.user.username,
                          )
                        }
                        title="Remove friend"
                        className="rounded-md p-1.5 text-(--text-muted) opacity-0 transition-opacity hover:bg-(--bg-3) hover:text-rose-400 group-hover:opacity-100 touch:opacity-100"
                      >
                        <UserMinus size={14} />
                      </button>
                      <button
                        onClick={() =>
                          blockUser({
                            userId: f.user.id,
                            username: f.user.username,
                            name: f.user.display || f.user.username,
                          })
                        }
                        title="Block"
                        className="rounded-md p-1.5 text-(--text-muted) opacity-0 transition-opacity hover:bg-(--bg-3) hover:text-rose-400 group-hover:opacity-100 touch:opacity-100"
                      >
                        <Ban size={14} />
                      </button>
                    </div>
                  ))
                )}
              </div>

              {/* Blocked */}
              {blocked.length > 0 && (
                <div>
                  <p className="mb-1 px-1 text-[10px] uppercase tracking-wide text-(--text-muted)">
                    Blocked ({blocked.length})
                  </p>
                  {blocked.map((b) => (
                    <div
                      key={b.id}
                      className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-(--bg-2)"
                    >
                      <img
                        src={b.user.pfp}
                        alt=""
                        className="h-7 w-7 shrink-0 rounded-full object-cover opacity-60 grayscale"
                      />
                      <span className="min-w-0 flex-1 truncate text-(--text-muted)">
                        {b.user.display || b.user.username}
                      </span>
                      <button
                        onClick={() => unblockUser(b.user.id)}
                        className="flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-(--text-muted) hover:bg-(--bg-3) hover:text-(--text)"
                      >
                        <UserX size={13} /> Unblock
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {!voiceBarInMain && voiceBar}

        {me && (
          <div className="flex shrink-0 items-center gap-2 border-t border-(--border-4) px-3 py-4">
            <button
              onClick={() => openProfile(me.username)}
              title="Your profile"
              className="flex min-w-0 flex-1 items-center gap-2 text-left"
            >
              <img
                src={me.pfp}
                alt=""
                className="h-8 w-8 rounded-full object-cover"
              />
              <span className="truncate text-sm text-(--bright-text)">
                {me.display || me.username}
              </span>
            </button>
            {hasModAccess && (
              <button
                onClick={() => setShowModTools(true)}
                title="Moderation tools"
                className="rounded-md p-1.5 text-(--text-muted) hover:bg-(--bg-3) hover:text-(--bright-text)"
              >
                <Flag size={16} />
              </button>
            )}
            {can(myPerms, PERMISSIONS.MANAGE_ROLES) && (
              <button
                onClick={() => setShowRoles(true)}
                title="Manage roles"
                className="rounded-md p-1.5 text-(--text-muted) hover:bg-(--bg-3) hover:text-(--bright-text)"
              >
                <Shield size={16} />
              </button>
            )}
          </div>
        )}
      </aside>

      {}
      <main className={`flex min-w-0 flex-1 flex-col ${(isMobile && mobileShowList) || view === "dms" || showPlay ? "hidden" : ""}`}>
        <header className="flex h-14 shrink-0 items-center gap-2 border-b border-(--border-4) px-2 sm:px-4">
          {isMobile && (
            <button
              type="button"
              onClick={() => setMobileShowList(true)}
              aria-label="Back"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-(--text-muted) hover:bg-(--bg-2) hover:text-(--bright-text) relative"
            >
              <ArrowLeft size={18} />
              {/* The list this goes back to is where unread counts live, and
                  it is off screen for as long as a channel is open. */}
              {channelUnreadTotal > 0 && (
                <span className={`${COUNT_BADGE} absolute -right-1 -top-0.5`}>{channelUnreadTotal}</span>
              )}
            </button>
          )}
          <Hash size={18} className="text-(--text-muted)" />
          <span className="font-semibold text-(--bright-text) min-w-0 truncate">
            {active ?? "—"}
          </span>
          <MessageSearch
            value={searchQ}
            onChange={setSearchQ}
            onSubmit={(q) => void runSearch(q)}
            onClear={clearSearch}
            showClear={searchResults !== null}
            currentRoom={view === "channels" ? active : null}
            channels={searchChannels}
            members={members}
            staff={staffSearch}
            authHeaders={authHeaders}
            className="ml-auto hidden w-56 shrink-0 items-center gap-1.5 rounded-lg bg-(--bg-2) px-2 py-1.5 sm:flex"
            inputClassName="min-w-0 flex-1 bg-transparent text-xs text-(--bright-text) outline-none placeholder:text-(--text-muted)"
          />
          <button
            type="button"
            onClick={() => setMobileSearchOpen((v) => !v)}
            aria-label="Search messages"
            className={`ml-auto flex h-9 w-9 shrink-0 items-center justify-center rounded-md hover:bg-(--bg-2) hover:text-(--bright-text) sm:hidden ${
              mobileSearchOpen ? "text-(--accent)" : "text-(--text-muted)"
            }`}
          >
            <Search size={18} />
          </button>
          {view === "channels" && activeChannel?.kind === "casino" && (
            <button
              type="button"
              onClick={() => setCasinoHelpOpen(true)}
              aria-label="Casino commands"
              title="Casino commands"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-(--text-muted) hover:bg-(--bg-2) hover:text-(--bright-text)"
            >
              <CircleHelp size={18} />
            </button>
          )}
          <CasinoHelp
            open={casinoHelpOpen}
            onClose={closeCasinoHelp}
            meId={meId}
            authHeaders={authHeaders}
            onPick={(cmd) => {
              setCasinoHelpOpen(false);
              setInput(`/${cmd} `);
              inputRef.current?.focus();
            }}
          />
          {view === "channels" && (
            <button
              type="button"
              onClick={() => setMobileMembersOpen(true)}
              aria-label="Members"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-(--text-muted) hover:bg-(--bg-2) hover:text-(--bright-text) lg:hidden"
            >
              <Users size={18} />
            </button>
          )}
        </header>
        {mobileSearchOpen && (
          <MessageSearch
            value={searchQ}
            onChange={setSearchQ}
            onSubmit={(q) => void runSearch(q)}
            onClear={clearSearch}
            showClear={searchResults !== null}
            currentRoom={view === "channels" ? active : null}
            channels={searchChannels}
            members={members}
            staff={staffSearch}
            authHeaders={authHeaders}
            autoFocus
            className="flex shrink-0 items-center gap-1.5 border-b border-(--border-4) bg-(--bg-2) px-3 py-2 sm:hidden"
            inputClassName="min-w-0 flex-1 bg-transparent text-sm text-(--bright-text) outline-none placeholder:text-(--text-muted)"
          />
        )}
        {/* Up here, not by the composer: Disconnect would sit a thumb's width
            above Send. */}
        {voiceBarInMain && voiceBar}

        {searchResults !== null ? (
          <div className="flex-1 overflow-y-auto p-3">
            <div className="mb-2 text-xs font-medium text-(--text-muted)">
              {searching && searchResults.length === 0
                ? "Searching…"
                : `${searchResults.length}${searchNext ? "+" : ""} result${searchResults.length === 1 ? "" : "s"} ${
                    searchScope === "all" ? "in every channel" : `in #${searchScope}`
                  }`}
            </div>
            {searchError && (
              <div className="mb-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                {searchError}
              </div>
            )}
            <ul className="space-y-1">
              {searchResults.map((r) => (
                <li key={r.id}>
                  <button
                    type="button"
                    onClick={() => openSearchResult(r)}
                    className="flex w-full flex-col gap-0.5 rounded-lg px-3 py-2 text-left hover:bg-(--bg-2)"
                  >
                    <span className="flex items-center gap-2 text-xs">
                      <span className="font-semibold text-(--bright-text)">
                        {personLabel({ username: r.username, display: r.display ?? r.username })}
                      </span>
                      <span className="text-(--text-muted)">
                        {r.room && channels.some((c) => c.name === r.room) ? `#${r.room}` : "Direct message"}
                        {" · "}
                        {new Date(r.sentAt).toLocaleDateString()}
                      </span>
                    </span>
                    <span className="truncate text-sm text-(--text)">
                      {previewText(r.content)}
                    </span>
                  </button>
                </li>
              ))}
              {!searching && searchResults.length === 0 && !searchError && (
                <li className="py-6 text-center text-sm text-(--text-muted)">No matches.</li>
              )}
            </ul>
            {searchNext && (
              <button
                type="button"
                onClick={() => void runSearch(searchQ, searchNext)}
                disabled={searching}
                className="mx-auto mt-2 flex h-8 items-center rounded-lg border border-(--border-4) bg-(--bg-2) px-3 text-xs font-medium text-(--bright-text) transition-colors hover:bg-(--bg-3) disabled:pointer-events-none disabled:opacity-50"
              >
                {searching ? "Loading…" : "Load more"}
              </button>
            )}
          </div>
        ) : (
        <div className="relative flex min-h-0 flex-1 flex-col">
        <div ref={scrollRef} onScroll={handleScroll} className="flex-1 overflow-y-auto px-4 py-3">
          {messageRows}
          {messages.length === 0 && (
            <div className="flex h-full items-center justify-center text-sm text-(--text-muted)">
              {target
                ? "No messages yet — say hi!"
                : "Select a channel to start chatting."}
            </div>
          )}
        </div>
        {/* Sits outside the scroll container so it stays put while the list
            moves. Only rendered once a message has arrived out of view — the
            alternative to yanking the view down is telling you it happened. */}
        {showJumpToBottom && (
          <button
            onClick={jumpToBottom}
            className="absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-1.5 rounded-chip bg-(--accent) px-3 py-1.5 text-xs font-medium text-black shadow-lg hover:brightness-110"
          >
            <ChevronDown size={14} />
            {missedCount === 1 ? "1 new message" : `${missedCount} new messages`}
          </button>
        )}
        </div>
        )}

        {msgMenu && byId.has(msgMenu.id) && (() => {
          const m = byId.get(msgMenu.id)!;
          const mine = m.fromUserId === me?.id;
          // The star is on the hover toolbar, and touch gets this menu instead
          // of that toolbar.
          const gifFavId =
            m.imageUrl && window.matchMedia("(hover: none)").matches ? giphyIdFromUrl(m.imageUrl) : null;
          return (
            <ContextMenu
              x={msgMenu.x}
              y={msgMenu.y}
              onClose={closeMsgMenu}
              reactions={QUICK_REACTIONS.slice(0, 4).map((e) => ({
                emoji: e,
                src: twemojiUrl(e),
                mine: !!m.reactions?.some((g) => g.emoji === e && g.userIds.includes(me?.id ?? "")),
              }))}
              onReact={(e) => toggleReaction(m.id, e)}
              items={[
                { label: "Add reaction", icon: <SmilePlus size={14} />, onSelect: () => openReactionPicker(m.id) },
                "divider",
                { label: "Reply", icon: <Reply size={14} />, onSelect: () => { setReplyingTo(m); inputRef.current?.focus(); } },
                mine && { label: "Edit message", icon: <Pencil size={14} />, onSelect: () => startEditing(m) },
                !!m.content && { label: "Copy text", icon: <Copy size={14} />, onSelect: () => copy(m.content) },
                !!gifFavId && {
                  label: gifFavIds.has(gifFavId) ? "Remove from favorites" : "Favorite GIF",
                  icon: <Star size={14} />,
                  onSelect: () => toggleGifFav({ id: gifFavId, url: m.imageUrl! }),
                },
                !mine && {
                  label: "Mention",
                  icon: <AtSign size={14} />,
                  onSelect: () => {
                    setInput((prev) => `${prev}${prev && !/\s$/.test(prev) ? " " : ""}@${m.username} `);
                    inputRef.current?.focus();
                  },
                },
                { label: "View profile", icon: <CircleUser size={14} />, onSelect: () => openProfile(m.username) },
                "divider",
                !mine && !blockedIds.has(m.fromUserId) && {
                  label: "Block user",
                  icon: <UserX size={14} />,
                  onSelect: () => void blockUser({ userId: m.fromUserId, username: m.username }),
                },
                !mine && { label: "Report message", icon: <Flag size={14} />, danger: true, onSelect: () => reportMessage(m.id) },
                (mine || can(myPerms, PERMISSIONS.MANAGE_MESSAGES)) && {
                  label: "Delete message",
                  icon: <Trash2 size={14} />,
                  danger: true,
                  onSelect: () => deleteMessage(m.id),
                },
                "divider",
                { label: "Copy message ID", icon: <IdCard size={14} />, onSelect: () => copy(String(m.id)) },
              ]}
            />
          );
        })()}

        {navMenu?.channel != null && (() => {
          const ch = channels.find((c) => c.name === navMenu.channel);
          if (!ch) return null;
          const key = `ch:${ch.name}`;
          const canLock = can(myPerms, PERMISSIONS.LOCKDOWN);
          const staff: (MenuEntry | false)[] = [
            isChannelManager && { label: "Edit channel", icon: <Settings size={14} />, onSelect: () => openChannelSettings(ch) },
            canLock && {
              label: ch.locked ? "Unlock channel" : "Lock channel",
              icon: ch.locked ? <LockOpen size={14} /> : <Lock size={14} />,
              onSelect: () => void setChannelLocked(ch.name, !ch.locked),
            },
            isChannelManager && { label: "Create channel", icon: <Plus size={14} />, onSelect: toggleCreateChannel },
            isChannelManager && ch.name !== "general" && {
              label: "Delete channel",
              icon: <Trash2 size={14} />,
              danger: true,
              onSelect: () => void deleteChannel(ch.name),
            },
          ];
          return (
            <ContextMenu
              x={navMenu.x}
              y={navMenu.y}
              onClose={closeNavMenu}
              items={[
                ...(ch.kind === "voice"
                  ? [
                      voice.room === ch.name
                        ? { label: "Leave voice", icon: <PhoneOff size={14} />, onSelect: () => void hangUp() }
                        : { label: "Join voice", icon: <Volume2 size={14} />, onSelect: () => void voice.join("channel", ch.name) },
                    ]
                  : [
                      {
                        label: "Mark as read",
                        icon: <CheckCheck size={14} />,
                        disabled: !unread[key] && !activity.has(key),
                        onSelect: () => markRead([ch.name]),
                      },
                      muted.has(ch.name)
                        ? { label: "Unmute channel", icon: <Bell size={14} />, onSelect: () => toggleMute(ch.name) }
                        : { label: "Mute channel", icon: <BellOff size={14} />, onSelect: () => toggleMute(ch.name) },
                    ]),
                staff.some(Boolean) && "divider",
                ...staff,
                "divider",
                { label: "Copy channel name", icon: <IdCard size={14} />, onSelect: () => copy(ch.name) },
              ]}
            />
          );
        })()}

        {voiceMenu && (() => {
          const p = voice.participants.find((x) => x.id === voiceMenu.userId);
          if (!p) return null;
          const share = voice.screenShares.find((s) => s.id === p.id);
          return (
            <ContextMenu
              x={voiceMenu.x}
              y={voiceMenu.y}
              onClose={closeVoiceMenu}
              items={[
                {
                  label: "User volume",
                  icon: <Volume2 size={14} />,
                  slider: { value: p.volume, max: 100, onChange: (v) => voice.setVolume(p.id, v) },
                },
                !!share && {
                  label: "Screen share volume",
                  icon: <Monitor size={14} />,
                  slider: { value: share.volume, max: 100, onChange: (v) => voice.setScreenVolume(p.id, v) },
                },
                p.volume !== 100 && {
                  label: "Reset volume",
                  icon: <RotateCcw size={14} />,
                  onSelect: () => voice.setVolume(p.id, 100),
                },
                "divider",
                {
                  label: "View profile",
                  icon: <CircleUser size={14} />,
                  // A voice participant's name is their display name, which
                  // the profile lookup 404s on and the card closes; go by id.
                  onSelect: () => {
                    const known = members.find((m) => m.id === p.id);
                    if (known) openProfile(known.username);
                    else void fetchBrief([p.id]).then(({ list }) => list[0] && openProfile(list[0].username));
                  },
                },
                { label: "Copy user ID", icon: <IdCard size={14} />, onSelect: () => copy(p.id) },
              ]}
            />
          );
        })()}

        {navMenu?.category != null && (() => {
          const cat = categories.find((c) => c.id === navMenu.category);
          if (!cat) return null;
          const inside = channels.filter((c) => c.categoryId === cat.id).map((c) => c.name);
          const collapsed = collapsedCats.has(cat.id);
          return (
            <ContextMenu
              x={navMenu.x}
              y={navMenu.y}
              onClose={closeNavMenu}
              items={[
                {
                  label: "Mark all as read",
                  icon: <CheckCheck size={14} />,
                  disabled: !inside.some((n) => unread[`ch:${n}`] || activity.has(`ch:${n}`)),
                  onSelect: () => markRead(inside),
                },
                {
                  label: collapsed ? "Expand category" : "Collapse category",
                  icon: collapsed ? <ChevronDown size={14} /> : <ChevronRight size={14} />,
                  onSelect: () => toggleCat(cat.id),
                },
                isChannelManager && "divider",
                isChannelManager && { label: "Rename category", icon: <Pencil size={14} />, onSelect: () => void renameCategory(cat) },
                isChannelManager && { label: "Create channel", icon: <Plus size={14} />, onSelect: toggleCreateChannel },
                isChannelManager && {
                  label: "Delete category",
                  icon: <Trash2 size={14} />,
                  danger: true,
                  onSelect: () => void deleteCategory(cat),
                },
              ]}
            />
          );
        })()}

        {error && (
          // Only a successful send used to clear this, so a refused message
          // (the word filter hands the draft back) left it up until reload.
          <div className="flex items-center gap-2 border-t border-rose-500/30 bg-rose-500/10 py-0.5 pl-4 pr-2 text-xs text-rose-300">
            <span className="min-w-0 flex-1">{error}</span>
            <button
              type="button"
              onClick={() => setError(null)}
              aria-label="Dismiss"
              title="Dismiss"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-(--text-muted) hover:bg-(--bg-3) hover:text-(--bright-text) transition-colors"
            >
              <X size={16} />
            </button>
          </div>
        )}
        {notice && (
          <div className="border-t border-(--accent)/30 bg-(--accent)/10 px-4 py-1.5 text-xs text-(--accent)">
            {notice}
          </div>
        )}

        <div className="relative border-t border-(--border-4) px-4 py-3">
          {(() => {
            const slashQuery =
              input.startsWith("/") && !input.includes(" ")
                ? input.slice(1).toLowerCase()
                : null;
            const slashMatches =
              slashQuery !== null
                ? SLASH_COMMANDS.filter(
                    (c) =>
                      c.name.startsWith(slashQuery) &&
                      (!c.mod || canModerate || isChannelManager) &&
                      (c.perm === undefined || can(myPerms, c.perm)) &&
                      (!c.casino || activeChannel?.kind === "casino") &&
                      (!c.owner || isOwner),
                  )
                : [];
            return (
              <AnimatePresence>
              {slashMatches.length > 0 && (
              <motion.div
                className="absolute bottom-full left-4 right-4 mb-2 max-h-72 overflow-y-auto rounded-xl border border-(--border-4) bg-(--bg-1) p-1 shadow-xl"
                initial={{ opacity: 0, scale: 0.95, y: 4 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.95, y: 4 }}
                transition={{ duration: 0.12 }}
              >
                <p className="px-2 py-1 text-[10px] uppercase tracking-wide text-(--text-muted)">
                  Commands
                </p>
                {slashMatches.map((c) => (
                  <button
                    key={c.name}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      setInput(`/${c.name} `);
                      inputRef.current?.focus();
                    }}
                    className="flex w-full items-baseline gap-2 rounded-md px-2 py-1.5 text-left hover:bg-(--bg-3)"
                  >
                    <span className="font-medium text-(--bright-text)">
                      /{c.name}
                    </span>
                    <span className="text-xs text-(--text-muted)">{c.args}</span>
                    <span className="ml-auto truncate text-xs text-(--text-muted)">
                      {c.desc}
                    </span>
                    {c.mod && (
                      <Shield size={11} className="shrink-0 text-rose-400/70" />
                    )}
                  </button>
                ))}
              </motion.div>
              )}
              </AnimatePresence>
            );
          })()}
          {composingPoll && (
            <PollComposer
              onCancel={() => {
                setComposingPoll(false);
                setPollDraft(null);
              }}
              onSubmit={(draft) => {
                setPollDraft(draft);
                setComposingPoll(false);
              }}
            />
          )}
          {pollDraft && !composingPoll && (
            <div className="mb-2 flex items-center justify-between rounded-lg bg-(--bg-2) px-3 py-1.5 text-xs">
              <span className="truncate text-(--text-muted)">
                Poll attached:{" "}
                <span className="font-medium text-(--bright-text)">
                  {pollDraft.question}
                </span>{" "}
                ({pollDraft.options.length} options)
              </span>
              <button
                onClick={() => setPollDraft(null)}
                aria-label="Remove poll"
                className="text-(--text-muted) hover:text-(--bright-text)"
              >
                <X size={14} />
              </button>
            </div>
          )}

          {pendingImageUrl && (
            <div className="mb-2 flex items-center justify-between gap-2 rounded-lg bg-(--bg-2) px-3 py-1.5 text-xs">
              <span className="flex min-w-0 items-center gap-2 text-(--text-muted)">
                <img
                  src={pendingImageUrl}
                  alt=""
                  className="h-10 w-10 shrink-0 rounded-md object-cover"
                />
                <span className="truncate">
                  {uploading ? "Uploading…" : "Image attached"}
                </span>
              </span>
              <button
                onClick={() => setPendingImage(null)}
                disabled={uploading}
                aria-label="Remove image"
                title="Remove image"
                className="text-(--text-muted) hover:text-(--bright-text) disabled:opacity-50 disabled:pointer-events-none"
              >
                <X size={14} />
              </button>
            </div>
          )}

          {replyingTo && (
            <div className="mb-2 flex items-center justify-between rounded-lg bg-(--bg-2) px-3 py-1.5 text-xs">
              <span className="truncate text-(--text-muted)">
                Replying to{" "}
                <span className="font-medium text-(--bright-text)">
                  {replyingTo.username}
                </span>
              </span>
              <button
                onClick={() => setReplyingTo(null)}
                className="text-(--text-muted) hover:text-(--bright-text)"
              >
                <X size={14} />
              </button>
            </div>
          )}

          <AnimatePresence>
          {showEmoji && (
            <EmojiPanel onPick={insertEmoji} onClose={() => setShowEmoji(false)} />
          )}
          </AnimatePresence>

          {mentionToken && mentionMatches.length > 0 && (
            <motion.div
              className="absolute bottom-full mb-2 left-4 right-4 w-[95.75%] box-border overflow-hidden rounded-xl border border-(--border-4) bg-(--bg-1) p-1 shadow-xl"
              initial={{ opacity: 0, scale: 0.97 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ duration: 0.1 }}
            >
              <p className="px-2 py-1 text-[10px] text-(--text-muted)">
                Members matching @{mentionToken.query}
              </p>
              {mentionMatches.map((mtn, i) => (
                <button
                  key={mtn.username}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    applyMentionMatch(mtn.username);
                  }}
                  onMouseEnter={() => setMentionSel(i)}
                  className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm ${
                    i === mentionSel
                      ? "bg-(--bg-3) text-(--bright-text)"
                      : "text-(--text-muted)"
                  }`}
                >
                  {mtn.pfp ? (
                    <img
                      src={mtn.pfp}
                      alt={mtn.username}
                      draggable={false}
                      className="h-5 w-5 rounded-full object-cover"
                    />
                  ) : (
                    <span className="flex h-5 w-5 items-center justify-center rounded-full bg-(--accent)/20 text-[11px] font-bold text-(--accent)">
                      @
                    </span>
                  )}
                  <span className="truncate font-medium">@{mtn.username}</span>
                  {mtn.label !== mtn.username && (
                    <span className="truncate text-xs text-(--text-muted)">
                      {mtn.label}
                    </span>
                  )}
                </button>
              ))}
            </motion.div>
          )}

          {emojiToken && emojiMatches.length > 0 && (
            <EmojiSuggest
              query={emojiToken.query}
              matches={emojiMatches}
              sel={emojiSel}
              onHover={setEmojiSel}
              onPick={applyEmojiMatch}
            />
          )}

          <AnimatePresence>
          {showGif && (
            <motion.div
              className="absolute bottom-full left-4 right-4 mb-2 flex max-h-80 flex-col overflow-hidden rounded-xl border border-(--border-4) bg-(--bg-1) shadow-xl"
              initial={{ opacity: 0, scale: 0.95, y: 4 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 4 }}
              transition={{ duration: 0.12 }}
            >
              <div className="flex items-center gap-2 border-b border-(--border-4) p-2">
                <Film size={15} className="shrink-0 text-(--text-muted)" />
                <input
                  // Not on touch: the keyboard would cover the grid.
                  autoFocus={!window.matchMedia("(hover: none)").matches}
                  value={gifQuery}
                  onChange={(e) => setGifQuery(e.target.value)}
                  placeholder="Search Giphy…"
                  className="h-8 flex-1 rounded-md bg-(--bg-2) px-2 text-sm text-(--bright-text) outline-none placeholder:text-(--text-muted)"
                />
                <button
                  onClick={() => {
                    setGifFavsOpen(!showingGifFavs);
                    setGifQuery("");
                  }}
                  title={showingGifFavs ? "Show trending" : "Show favorites"}
                  aria-label="Favorite GIFs"
                  aria-pressed={showingGifFavs}
                  className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors hover:bg-(--bg-3) ${showingGifFavs ? "text-(--accent)" : "text-(--text-muted) hover:text-(--bright-text)"}`}
                >
                  <Star size={16} fill={showingGifFavs ? "currentColor" : "none"} />
                </button>
                <span className="pr-1 text-[10px] text-(--text-muted)">
                  via GIPHY
                </span>
              </div>
              <div className="flex-1 overflow-y-auto p-2">
                {showingGifFavs && gifList.length === 0 ? (
                  <p className="py-6 text-center text-xs text-(--text-muted)">
                    No favorites yet. Star a GIF to save it.
                  </p>
                ) : gifLoading && gifList.length === 0 ? (
                  <p className="py-6 text-center text-xs text-(--text-muted)">
                    Loading…
                  </p>
                ) : gifList.length === 0 ? (
                  <p className="py-6 text-center text-xs text-(--text-muted)">
                    No GIFs found.
                  </p>
                ) : (
                  <div className="columns-3 gap-2 [&>div]:mb-2">
                    {gifList.map((g) => {
                      const fav = gifFavIds.has(g.id);
                      return (
                        <div key={g.id} className="group relative break-inside-avoid">
                          <button
                            onClick={() => sendGif(g.id)}
                            className="block w-full overflow-hidden rounded-lg border border-(--border-4) hover:border-(--accent)"
                          >
                            <StillImg
                              src={g.url}
                              still={giphyStillUrl(g.url)}
                              alt={g.title || "Favorite GIF"}
                              loading="lazy"
                              decoding="async"
                              className="w-full"
                            />
                          </button>
                          <button
                            onClick={() => toggleGifFav({ id: g.id, url: g.url })}
                            title={fav ? "Remove from favorites" : "Favorite GIF"}
                            aria-label={fav ? "Remove from favorites" : "Favorite GIF"}
                            className={`absolute right-1 top-1 flex h-8 w-8 items-center justify-center rounded-lg bg-(--bg-1)/80 transition-colors hover:bg-(--bg-3) ${fav ? "text-(--accent)" : "text-(--text-muted) opacity-0 hover:text-(--bright-text) group-hover:opacity-100 focus-visible:opacity-100 touch:opacity-100"}`}
                          >
                            <Star size={16} fill={fav ? "currentColor" : "none"} />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </motion.div>
          )}
          </AnimatePresence>

          <AnimatePresence>
          {showShare && (
            <motion.div
              className="absolute bottom-full left-4 right-4 mb-2 flex max-h-80 flex-col overflow-hidden rounded-xl border border-(--border-4) bg-(--bg-1) shadow-xl"
              initial={{ opacity: 0, scale: 0.95, y: 4 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 4 }}
              transition={{ duration: 0.12 }}
            >
              <div className="flex items-center gap-2 border-b border-(--border-4) p-2">
                <Music2 size={15} className="shrink-0 text-(--text-muted)" />
                <span className="text-sm font-medium text-(--bright-text)">
                  Share music
                </span>
              </div>
              <div className="flex-1 overflow-y-auto p-2">
                {partyRoster && (
                  <>
                    <p className="px-1 py-1 text-[10px] font-semibold uppercase tracking-wide text-(--text-muted)">
                      Listening party
                    </p>
                    <button
                      onClick={() => {
                        void sendShare({
                          partyInvite: {
                            partyId: partyRoster.id,
                            hostName:
                              partyRoster.members.find(
                                (m) => m.userId === partyRoster.hostId,
                              )?.username ?? me?.username ?? "Someone",
                          },
                        });
                      }}
                      className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-sm text-(--text) hover:bg-(--bg-2) hover:text-(--bright-text)"
                    >
                      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-(--bg-2)">
                        <Users size={14} className="text-(--text-muted)" />
                      </div>
                      <span className="min-w-0 flex-1 truncate">
                        Invite to the party ({partyRoster.members.length} listening)
                      </span>
                    </button>
                  </>
                )}
                {sharePlaylists.length === 0 && shareRecent.length === 0 && !partyRoster ? (
                  <p className="py-6 text-center text-xs text-(--text-muted)">
                    Nothing to share yet — play a song or make a playlist first.
                  </p>
                ) : (
                  <>
                    {sharePlaylists.length > 0 && (
                      <>
                        <p className="px-1 py-1 text-[10px] font-semibold uppercase tracking-wide text-(--text-muted)">
                          Your playlists
                        </p>
                        {sharePlaylists.map((p) => (
                          <button
                            key={p.id}
                            onClick={() => sendShare({ sharedPlaylistId: p.id })}
                            className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-sm text-(--text) hover:bg-(--bg-2) hover:text-(--bright-text)"
                          >
                            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-(--bg-2)">
                              <ListPlus size={14} className="text-(--text-muted)" />
                            </div>
                            <span className="min-w-0 flex-1 truncate">{p.name}</span>
                            <span className="shrink-0 text-xs text-(--text-muted)">
                              {p.tracks.length}
                            </span>
                          </button>
                        ))}
                      </>
                    )}
                    {shareRecent.length > 0 && (
                      <>
                        <p className="px-1 py-1 mt-1 text-[10px] font-semibold uppercase tracking-wide text-(--text-muted)">
                          Recently played
                        </p>
                        {shareRecent.map((t) => (
                          <button
                            key={t.id}
                            onClick={() =>
                              sendShare({
                                trackShare: t as unknown as Record<
                                  string,
                                  unknown
                                >,
                              })
                            }
                            className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-sm text-(--text) hover:bg-(--bg-2) hover:text-(--bright-text)"
                          >
                            {t.artwork ? (
                              <img
                                src={t.artwork}
                                loading="lazy"
                                decoding="async"
                                alt=""
                                className="h-8 w-8 shrink-0 rounded-lg object-cover"
                              />
                            ) : (
                              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-(--bg-2)">
                                <Music2 size={14} className="text-(--text-muted)" />
                              </div>
                            )}
                            <span className="min-w-0 flex-1 truncate">
                              {t.title}
                              <span className="text-(--text-muted)"> — {t.artist}</span>
                            </span>
                          </button>
                        ))}
                      </>
                    )}
                  </>
                )}
              </div>
            </motion.div>
          )}
          </AnimatePresence>

          {typingUsers.length > 0 && (
            <div className="mb-1 truncate text-xs text-(--text-muted)">
              {typingUsers.length === 1
                ? `${typingUsers[0].username} is typing…`
                : typingUsers.length === 2
                  ? `${typingUsers[0].username} and ${typingUsers[1].username} are typing…`
                  : `${typingUsers.length} people are typing…`}
            </div>
          )}

          {target && !canPostHere ? (
            <div className="flex items-center justify-center gap-2 rounded-xl bg-(--bg-2) py-3 text-sm text-(--text-muted)">
              {activeChannel?.locked ? (
                <>
                  <Lock size={15} />
                  #{active} is locked. Only managers can post.
                </>
              ) : (
                <>
                  <Megaphone size={15} />
                  {activeChannel?.trustedOnly
                    ? `#${active} is for trusted members. Keep chatting elsewhere and you'll unlock it.`
                    : `You don't have permission to post in #${active}.`}
                </>
              )}
            </div>
          ) : (
            <div className="flex items-end gap-2">
              <input
                ref={fileRef}
                type="file"
                accept="image/*"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) setPendingImage(f);
                  // Otherwise picking the same file again fires no change.
                  e.target.value = "";
                }}
              />
              {/* Five fixed buttons left a phone's textarea a 60px sliver, so
                  below sm the image, GIF, music and poll buttons fold into
                  this one and its menu. Lit while one of theirs is open, the
                  way their own buttons are. */}
              <button
                type="button"
                onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  setAttachMenu({ x: r.left, y: r.top });
                }}
                disabled={!target || !canPostHere}
                aria-label="Attach"
                title="Attach"
                className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-(--bg-2) transition-colors hover:text-(--bright-text) disabled:opacity-50 disabled:pointer-events-none sm:hidden ${
                  showGif || showShare || composingPoll || pollDraft ? "text-(--accent)" : "text-(--text-muted)"
                }`}
              >
                <Plus size={16} />
              </button>
              {attachMenu && (
                <ContextMenu
                  x={attachMenu.x}
                  y={attachMenu.y}
                  onClose={closeAttachMenu}
                  items={[
                    {
                      label: mediaRevoked ? "Staff turned off images for you" : "Image",
                      icon: <ImagePlus size={14} />,
                      disabled: uploading || mediaRevoked,
                      onSelect: () => fileRef.current?.click(),
                    },
                    {
                      label: mediaRevoked ? "Staff turned off GIFs for you" : "GIF",
                      icon: <Film size={14} />,
                      disabled: mediaRevoked,
                      onSelect: () => setShowGif((v) => !v),
                    },
                    { label: "Share music", icon: <Music2 size={14} />, onSelect: () => setShowShare((v) => !v) },
                    can(myPerms, PERMISSIONS.CREATE_POLLS) && {
                      label: "Poll",
                      icon: <BarChart3 size={14} />,
                      onSelect: () => setComposingPoll((v) => !v),
                    },
                  ]}
                />
              )}
              <button
                onClick={() => {
                  fileRef.current?.click();
                }}
                disabled={!target || uploading || !canPostHere || mediaRevoked}
                title={mediaRevoked ? "Staff turned off images for you" : "Attach image"}
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-(--bg-2) text-(--text-muted) transition-colors hover:text-(--bright-text) disabled:opacity-40 max-sm:hidden"
              >
                <ImagePlus size={18} />
              </button>
              <button
                onClick={() => setShowGif((v) => !v)}
                disabled={!target || !canPostHere || mediaRevoked}
                title={mediaRevoked ? "Staff turned off GIFs for you" : "GIF"}
                className={`flex h-10 shrink-0 items-center justify-center rounded-xl bg-(--bg-2) px-2.5 text-xs font-bold tracking-wide transition-colors hover:text-(--bright-text) disabled:opacity-40 max-sm:hidden ${
                  showGif ? "text-(--accent)" : "text-(--text-muted)"
                }`}
              >
                GIF
              </button>
              <button
                onClick={() => setShowShare((v) => !v)}
                disabled={!target || !canPostHere}
                title="Share a song or playlist"
                className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-(--bg-2) transition-colors hover:text-(--bright-text) disabled:opacity-40 max-sm:hidden ${
                  showShare ? "text-(--accent)" : "text-(--text-muted)"
                }`}
              >
                <Music2 size={18} />
              </button>
              <textarea
                ref={inputRef}
                value={input}
                onChange={(e) => {
                  setInput(e.target.value);
                  // Editing the message is dealing with whatever refused it.
                  if (error) setError(null);
                  const caret =
                    e.target.selectionStart ?? e.target.value.length;
                  detectEmojiToken(e.target.value, caret);
                  detectMentionToken(e.target.value, caret);
                  const now = Date.now();
                  if (
                    e.target.value.trim() &&
                    now - lastTypingPingRef.current > 2500
                  ) {
                    lastTypingPingRef.current = now;
                    liveSockRef.current?.send("typing");
                  }
                }}
                onBlur={() => {
                  setTimeout(closeEmojiAutocomplete, 120);
                  setTimeout(closeMentionAutocomplete, 120);
                }}
                onKeyDown={(e) => {
                  if (mentionToken && mentionMatches.length > 0) {
                    if (e.key === "ArrowDown") {
                      e.preventDefault();
                      setMentionSel((s) => (s + 1) % mentionMatches.length);
                      return;
                    }
                    if (e.key === "ArrowUp") {
                      e.preventDefault();
                      setMentionSel(
                        (s) =>
                          (s - 1 + mentionMatches.length) %
                          mentionMatches.length,
                      );
                      return;
                    }
                    if (e.key === "Enter" || e.key === "Tab") {
                      e.preventDefault();
                      applyMentionMatch(mentionMatches[mentionSel].username);
                      return;
                    }
                    if (e.key === "Escape") {
                      e.preventDefault();
                      closeMentionAutocomplete();
                      return;
                    }
                  }
                  if (emojiToken && emojiMatches.length > 0) {
                    if (e.key === "ArrowDown") {
                      e.preventDefault();
                      setEmojiSel((s) => (s + 1) % emojiMatches.length);
                      return;
                    }
                    if (e.key === "ArrowUp") {
                      e.preventDefault();
                      setEmojiSel(
                        (s) =>
                          (s - 1 + emojiMatches.length) % emojiMatches.length,
                      );
                      return;
                    }
                    if (e.key === "Enter" || e.key === "Tab") {
                      e.preventDefault();
                      applyEmojiMatch(emojiMatches[emojiSel][1]);
                      return;
                    }
                    if (e.key === "Escape") {
                      e.preventDefault();
                      closeEmojiAutocomplete();
                      return;
                    }
                  }
                  // Empty composer + ArrowUp edits your last message, the way
                  // every other chat client does it.
                  if (e.key === "ArrowUp" && !input) {
                    const mine = [...messages]
                      .reverse()
                      .find((m) => m.fromUserId === me?.id);
                    if (mine) {
                      e.preventDefault();
                      startEditing(mine);
                      return;
                    }
                  }
                  // Not on touch: a phone keyboard has no Shift+Enter, so Enter
                  // stays the newline there and the send button submits.
                  if (e.key === "Enter" && !e.shiftKey && !window.matchMedia("(hover: none)").matches) {
                    e.preventDefault();
                    if (pendingImage) {
                      if (!uploading) uploadImage(pendingImage);
                    } else send();
                  }
                }}
                onPaste={(e) => {
                  const file = Array.from(e.clipboardData.files).find((f) =>
                    f.type.startsWith("image/"),
                  );
                  if (!file || uploading || mediaRevoked) return;
                  // An image copied from a web page also carries its URL as
                  // text; without this the URL lands in the composer too.
                  e.preventDefault();
                  // Attach, don't post: a clipboard often holds a screenshot
                  // nobody meant to share, and the chip shows which one it is.
                  setPendingImage(file);
                }}
                rows={1}
                disabled={!target || !canPostHere}
                placeholder={
                  target
                    ? `Message #${active}`
                    : "Select a channel"
                }
                className="max-h-32 min-h-[40px] min-w-0 flex-1 resize-none [field-sizing:content] rounded-xl bg-(--bg-2) px-3 py-2.5 text-sm text-(--bright-text) outline-none placeholder:text-(--text-muted) disabled:opacity-50 touch:py-2"
              />
              {can(myPerms, PERMISSIONS.CREATE_POLLS) && (
                <button
                  onClick={() => setComposingPoll((v) => !v)}
                  disabled={!target || !canPostHere}
                  title="Poll"
                  className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-(--bg-2) transition-colors hover:text-(--bright-text) disabled:opacity-40 max-sm:hidden ${
                    composingPoll || pollDraft
                      ? "text-(--accent)"
                      : "text-(--text-muted)"
                  }`}
                >
                  <BarChart3 size={18} />
                </button>
              )}
              <button
                onClick={() => {
                  // Reopening starts on the full grid: the panel is unmounted
                  // while closed, so its search box starts empty.
                  setShowEmoji((v) => !v);
                }}
                disabled={!target || !canPostHere}
                title="Emoji"
                className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-(--bg-2) transition-colors hover:text-(--bright-text) disabled:opacity-40 ${
                  showEmoji ? "text-(--accent)" : "text-(--text-muted)"
                }`}
              >
                <Smile size={18} />
              </button>
              <button
                onClick={() =>
                  pendingImage ? uploadImage(pendingImage) : send()
                }
                disabled={
                  !target ||
                  uploading ||
                  (!input.trim() && !pollDraft && !pendingImage) ||
                  !canPostHere
                }
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-(--accent) text-black disabled:opacity-40"
              >
                <Send size={16} />
              </button>
            </div>
          )}
        </div>
      </main>

      {view === "dms" && (
        <Suspense fallback={null}>
          <DmPane
            meId={me?.id}
            online={online}
            friends={dmFriends}
            requestsOpen={dmRequestsOpen}
            className={isMobile && mobileShowList ? "hidden" : ""}
            isMobile={isMobile}
            onBack={() => setMobileShowList(true)}
            onAccepted={selectDm}
            renderBody={renderDmBody}
            emoji={dmEmoji}
            openProfile={openProfile}
            blockUser={blockUser}
          />
        </Suspense>
      )}

      {showPlay && (
        <div className={`flex min-w-0 flex-1 flex-col ${isMobile && mobileShowList ? "hidden" : ""}`}>
          {isMobile && (
            <button
              type="button"
              onClick={() => setMobileShowList(true)}
              className="flex h-10 shrink-0 items-center gap-2 border-b border-(--border-4) px-3 text-xs font-medium text-(--text)"
            >
              <ArrowLeft size={14} />
              Channels
            </button>
          )}
          <div className="min-h-0 flex-1">
            <Suspense fallback={null}>
              <PlayHub
                matchId={playMatch}
                code={playCode}
                joinId={playJoin}
                onOpen={(id, code) => {
                  setPlayMatch(id);
                  setPlayCode(code ?? null);
                  setPlayJoin(null);
                }}
              />
            </Suspense>
          </div>
        </div>
      )}

      {threadRoom && view === "channels" && !showPlay && (
        <div className="flex w-80 max-w-full shrink-0 flex-col border-l border-(--border-4) bg-(--bg-1) max-lg:fixed max-lg:inset-0 max-lg:z-40 max-lg:w-full">
          <Suspense fallback={null}>
            <MatchThread room={threadRoom.room} closed={threadRoom.closed} onClose={() => setThreadRoom(null)} />
          </Suspense>
        </div>
      )}

      {}
      {/* Not `isMobile`: the Members button shows below lg, and between 769px
          and lg neither the column nor (by the old test) the drawer rendered. */}
      {view === "channels" && !showPlay && !threadRoom && (isLg || mobileMembersOpen) && (
        <MembersSidebar
          members={members}
          online={online}
          idle={idle}
          topRoles={topRoles}
          roleColors={roleColors}
          userMeta={userMeta}
          token={token}
          isMobile={!isLg}
          onOpenProfile={openProfileFromMembers}
          onCloseMobile={closeMobileMembers}
        />
      )}

      <AnimatePresence>
        {(profile || profileLoading) && (
        <motion.div
          className="absolute inset-0 z-30 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={closeProfile}
        >
          <motion.div
            onClick={(e) => e.stopPropagation()}
            // The scroll is phone-only: an overflow box would clip the cards'
            // drop shadow on a screen where they fit side by side.
            // With the record as a third pill they wrap below about 1080px,
            // and then the box has to scroll on any screen.
            className={`max-w-[calc(100vw-2rem)] max-sm:max-h-full max-sm:overflow-y-auto ${hasModPanel ? "flex gap-3 items-start max-sm:flex-col max-sm:items-center" : ""}${hasModPanel && staffRecord ? " flex-wrap justify-center max-h-full overflow-y-auto max-sm:flex-nowrap" : ""}`}
            initial={{ opacity: 0, scale: 0.94, y: 10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.94, y: 10 }}
            transition={{ type: "spring", duration: 0.35, bounce: 0.2 }}
          >
            {profileLoading && !profile ? (
              <div className="w-96 rounded-2xl border border-(--border-4) bg-(--bg-1) p-8 text-center text-sm text-(--text-muted) shadow-2xl max-w-full">
                Loading…
              </div>
            ) : profile ? (
              <>
              {(() => {
                // Everything painted on the card goes translucent when the
                // user has a custom gradient, so it reads through instead of
                // being blocked out by opaque panels.
                const grad = !!parseCardGradient(profile.cardGradient);
                const surface = cardSurface(grad);
                return (
                <>
                <ProfileCardShell profile={profile} className="w-96 max-w-full shrink-0 shadow-2xl">
                <div
                  className={`h-28 w-full ${grad ? "" : "bg-(--bg-3)"}`}
                  // The same strip as the Profile page and the Members
                  // directory: with no banner, the name gradient, not grey.
                  style={cardBannerStyle(profile)}
                />
                <div className="px-5 pb-5">
                  <div className="-mt-10">
                    <DecoratedAvatar
                      src={profile.pfp}
                      size={80}
                      username={profile.username}
                      className={`ring-4 shadow-lg ${grad ? "ring-white/15" : "ring-(--bg-1)"}`}
                    />
                  </div>
                  <div className="mt-3 flex items-center gap-2 flex-wrap">
                    <PopoverDisplayName
                      username={profile.username}
                      display={profile.display || profile.username}
                    />
                    <TrustedMark roles={profile.badges} size={20} className="-ml-1" />
                    <NameTag username={profile.username} />
                    <Badges roles={profile.badges} showLabel />
                  </div>
                  <div className="text-xs text-(--text-muted) mt-0.5 font-mono">
                    @{profile.username}
                    {profile.pronouns && (
                      <span className="font-sans"> · {profile.pronouns}</span>
                    )}
                  </div>

                  <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-(--text-muted)">
                    {profile.accountNumber != null && (
                      <span className="flex items-center gap-1">
                        <Sparkles size={11} /> account #{profile.accountNumber}
                      </span>
                    )}
                    {profile.createdAt && (
                      <span className="flex items-center gap-1">
                        <Clock size={11} /> joined{" "}
                        {new Date(profile.createdAt).toLocaleDateString(undefined, {
                          month: "short",
                          day: "numeric",
                          year: "numeric",
                        })}
                      </span>
                    )}
                    {typeof profile.profileViews === "number" && (
                      <span className="flex items-center gap-1">
                        <Eye size={11} /> {profile.profileViews.toLocaleString()} views
                      </span>
                    )}
                    {typeof profile.messageCount === "number" && (
                      <span className="flex items-center gap-1">
                        <MessageSquare size={11} />{" "}
                        {profile.messageCount.toLocaleString()}{" "}
                        {profile.messageCount === 1 ? "message" : "messages"}
                      </span>
                    )}
                    {profile.plusUntil &&
                      new Date(profile.plusUntil).getTime() > Date.now() && (
                        <span className="flex items-center gap-1 text-(--accent)">
                          <Crown size={11} /> Plus
                        </span>
                      )}
                  </div>

                  {profileRoles.length > 0 && (
                    <div className="mt-3 flex flex-wrap gap-1.5">
                      {profileRoles.map((r) => (
                        <span
                          key={r.id}
                          className={`flex items-center gap-1.5 rounded-chip ${surface} px-2.5 py-1 text-[11px] font-medium`}
                          style={{
                            color: r.color ?? "var(--text)",
                          }}
                        >
                          <span
                            className="h-1.5 w-1.5 rounded-full"
                            style={{ background: r.color ?? "var(--text-muted)" }}
                          />
                          {r.name}
                        </span>
                      ))}
                    </div>
                  )}

                  <div className="mt-3 flex min-w-0">
                    <ActivityInline
                      userId={profile.id}
                      sessionToken={token}
                      listenAlong
                    />
                  </div>

                  {can(myPerms, PERMISSIONS.MANAGE_ROLES) &&
                    allRoles.length > 0 && (
                      <div className={`mt-3 rounded-lg ${surface} p-2`}>
                        <p className="mb-1.5 text-[10px] uppercase tracking-wide text-(--text-muted)">
                          Assign roles
                        </p>
                        <div className="flex flex-wrap gap-1">
                          {allRoles.map((r) => {
                            const has = profileRoles.some((x) => x.id === r.id);
                            return (
                              <button
                                key={r.id}
                                onClick={() => toggleUserRole(r, !has)}
                                className={`flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] transition-colors ${
                                  has
                                    ? "border-(--accent) text-(--bright-text)"
                                    : "border-(--border-4) text-(--text-muted) hover:text-(--text)"
                                }`}
                              >
                                <span
                                  className="h-2 w-2 rounded-full"
                                  style={{
                                    background: r.color ?? "var(--text-muted)",
                                  }}
                                />
                                {r.name}
                                {has && <Check size={11} />}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                  {profile.bio && (
                    <p className={`mt-4 max-h-28 overflow-y-auto whitespace-pre-wrap break-words rounded-xl ${surface} p-3 text-sm leading-relaxed text-(--text)`}>
                      {profile.bio}
                    </p>
                  )}
                  <PublicPlaylistStrip username={profile.username} />
                  {me && profile.id !== me.id && profileIsBlocked && (
                    <div className="mt-4 flex gap-2">
                      <button
                        onClick={() => {
                          void unblockUser(profile.id);
                        }}
                        className={`flex flex-1 items-center justify-center gap-1.5 rounded-xl ${surface} ${grad ? "hover:bg-black/40" : "hover:bg-(--bg-3)"} py-2.5 text-sm font-medium text-(--bright-text)`}
                      >
                        <UserX size={15} />
                        Unblock
                      </button>
                    </div>
                  )}
                  {me && profile.id !== me.id && !profileIsBlocked && (
                    <div className="mt-4 flex gap-2">
                      {profileIsFriend ? (
                        // Swaps to "Remove friend" on hover — the plain state
                        // still reads as status, but it is now actionable
                        // instead of dead text.
                        <button
                          onClick={() =>
                            removeFriend(
                              profile.id,
                              profile.display || profile.username,
                            )
                          }
                          className={`group/friend flex flex-1 items-center justify-center gap-1.5 rounded-xl ${surface} py-2.5 text-sm font-medium text-(--text-muted) hover:bg-rose-500/15 hover:text-rose-300`}
                        >
                          {/* touch: a tap acts at once, so the label has to
                              be the action and not the status. */}
                          <Check size={15} className="group-hover/friend:hidden touch:hidden" />
                          <UserMinus size={15} className="hidden group-hover/friend:block touch:block" />
                          <span className="group-hover/friend:hidden touch:hidden">Friends</span>
                          <span className="hidden group-hover/friend:inline touch:inline">Remove friend</span>
                        </button>
                      ) : profileIncoming ? (
                        <button
                          onClick={() => {
                            respondFriend(profileIncoming.id, true);
                            setProfile(null);
                          }}
                          className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-(--accent) py-2 text-sm font-medium text-black"
                        >
                          <UserPlus size={15} />
                          Accept
                        </button>
                      ) : profileOutgoing || friendState ? (
                        // Cancelling a sent request matters more than it looks:
                        // /request 409s on an existing pending row, so with no
                        // way to withdraw one, a request sent to the wrong
                        // person blocked ever friending them.
                        <button
                          onClick={() =>
                            removeFriend(
                              profile.id,
                              profile.display || profile.username,
                              true,
                            )
                          }
                          className={`group/req flex flex-1 items-center justify-center gap-1.5 rounded-xl ${surface} py-2.5 text-sm font-medium text-(--text-muted) hover:bg-rose-500/15 hover:text-rose-300`}
                        >
                          {/* Only once the request exists: before that
                              friendState is the progress or the server's
                              refusal, and touch has no un-hovered state to
                              read it in. */}
                          <Check size={14} className={`group-hover/req:hidden ${profileOutgoing ? "touch:hidden" : ""}`} />
                          <X size={14} className={`hidden group-hover/req:block ${profileOutgoing ? "touch:block" : ""}`} />
                          <span className={`group-hover/req:hidden ${profileOutgoing ? "touch:hidden" : ""}`}>{friendState || "Requested"}</span>
                          <span className={`hidden group-hover/req:inline ${profileOutgoing ? "touch:inline" : ""}`}>Cancel request</span>
                        </button>
                      ) : (
                        <button
                          onClick={addFriend}
                          className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-(--accent) py-2 text-sm font-medium text-black"
                        >
                          <UserPlus size={15} />
                          Add friend
                        </button>
                      )}
                      {dmCanMessage && (
                        <button
                          onClick={() => void messageUser(profile.id)}
                          className={`flex shrink-0 items-center justify-center gap-1.5 rounded-xl ${surface} px-3 py-2.5 text-sm font-medium text-(--bright-text) hover:bg-(--bg-3)`}
                        >
                          <MessageSquare size={15} />
                          Message
                        </button>
                      )}
                      <button
                        onClick={async () => {
                          const ok = await blockUser({
                            userId: profile.id,
                            username: profile.username,
                            name: profile.display || profile.username,
                          });
                          if (ok) setProfile(null);
                        }}
                        title="Block user"
                        className={`flex shrink-0 items-center justify-center rounded-xl ${surface} px-3 py-2.5 text-(--text-muted) hover:bg-rose-500/15 hover:text-rose-300`}
                      >
                        <Ban size={15} />
                      </button>
                    </div>
                  )}
                  {/* Every action above is hidden on your own card, which left
                      "Your profile" a dead end. Outside the shell (the bare
                      /chat route) there is no tab to open, so it navigates. */}
                  {me && profile.id === me.id && (
                    <button
                      onClick={() => {
                        closeProfile();
                        if (window.__cherriOpenTab) window.__cherriOpenTab("cherri://profile");
                        else navigate("/profile");
                      }}
                      className="mt-4 w-full h-9 px-3 rounded-xl bg-(--bg-2) border border-(--border-4) text-xs font-medium text-(--bright-text) hover:bg-(--bg-3) transition-colors disabled:opacity-50 disabled:pointer-events-none"
                    >
                      Edit profile
                    </button>
                  )}

                </div>
                </ProfileCardShell>
                {hasModPanel && (
                  <ProfileModPanel
                    key={`${profile.id}:${recordTicks.panel}`}
                    profile={profile}
                    me={me}
                    myPerms={myPerms}
                    authHeaders={authHeaders}
                    flash={flash}
                    activeRoomRef={activeRoomRef}
                    openProfile={openProfile}
                    onDeleted={() => setProfile(null)}
                    modMuteLength={modMuteLength}
                    setModMuteLength={setModMuteLength}
                    recordOpen={staffRecord}
                    onToggleRecord={() => patchSettings({ staffRecord: !staffRecord })}
                    onChanged={bumpRecord}
                  />
                  )}
                {hasModPanel && staffRecord && (
                  <Suspense fallback={null}>
                    <ModRecord
                      key={profile.id}
                      userId={profile.id}
                      username={profile.username}
                      authHeaders={authHeaders}
                      myPerms={myPerms}
                      onOpenUser={openProfile}
                      refresh={recordTicks.record}
                      onChanged={bumpPanel}
                    />
                  </Suspense>
                )}
                </>
                );
              })()}
              </>
            ) : null}
          </motion.div>
        </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {creating && (
        <Suspense fallback={null}>
        <ChannelSettings
          channel={null}
          categories={categories}
          roles={allRoles}
          authHeaders={authHeaders}
          onClose={() => setCreating(false)}
          onCreated={addChannel}
          onSaved={patchChannel}
          onDeleted={dropChannel}
        />
        </Suspense>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {lightboxUrl && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setLightboxUrl(null)}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-6 cursor-zoom-out"
          >
            <img
              src={lightboxUrl}
              alt="attachment"
              className="max-h-full max-w-full rounded-lg object-contain"
              onClick={(e) => e.stopPropagation()}
            />
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {showModTools && (
          <Suspense fallback={null}>
            <ModTools
              authHeaders={authHeaders}
              myPerms={myPerms}
              meId={me?.id ?? null}
              onClose={closeModTools}
              onOpenProfile={(username) => {
                closeModTools();
                openProfile(username);
              }}
              onJumpToMessage={openReportedMessage}
            />
          </Suspense>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {showRoles && (
        <Suspense fallback={null}>
        <RolesManager
          authHeaders={authHeaders}
          onClose={() => {
            setShowRoles(false);
            refreshRoleColors();
          }}
        />
        </Suspense>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {settingsChannel && (
        <Suspense fallback={null}>
        <ChannelSettings
          channel={settingsChannel}
          categories={categories}
          roles={allRoles}
          authHeaders={authHeaders}
          onClose={() => setSettingsChannel(null)}
          onSaved={patchChannel}
          onDeleted={dropChannel}
        />
        </Suspense>
        )}
      </AnimatePresence>

    </div>
  );
}
