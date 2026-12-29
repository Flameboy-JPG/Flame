import { Suspense, lazy, useEffect, useLayoutEffect, useRef, useState, useCallback } from "react";
import { motion, AnimatePresence } from "motion/react";
import {
  Plus,
  Search,
  MessageCircle,
  Pen,
  Trash2,
  PanelLeft,
  ArrowUp,
  Square,
  Image,
  ArrowDown,
  Copy,
  Atom,
  Lightbulb,
  Bot,
  MessagesSquare,
  Check,
  Gauge,
  PanelLeftClose,
  PanelLeftOpen,
  Sparkles,
  ChevronDown,
} from "lucide-react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { NAME } from "../lib/brand";
import { assetUrl } from "../lib/assetUrl";
import { loadAssistantLibs } from "../lib/externals";
import { escapeHtml, fenceHtml } from "../lib/assistantMarkdown";
import { confirmDialog, promptDialog } from "../lib/dialog";
import { authHeaders, getSessionToken } from "../lib/session";
import { getMe } from "../lib/me";
import { gatedFetch } from "../lib/check";
import { readDidSync } from "../lib/deviceId";
import { SCHEME } from "../lib/internalPages";
import { readJson, writeJson } from "../lib/storage";
import { copyText } from "../lib/clipboard";
import { recordAiMessage } from "../lib/achievements";
import { chatModel, DEFAULT_AI_MODEL } from "../lib/aiModels";
import ModelSelect from "../components/ModelSelect";
import type { LatticeStatus } from "../v2/Lattice";

// Fern's loader. Lazy and behind the build-time global, so Flame's bundle
// never carries it.
const Lattice = __FERN_BRAND__ ? lazy(() => import("../v2/Lattice")) : null;

declare global {
  interface Window {
    markdownit: any;
    hljs: any;
    renderMathInElement: any;
  }
}

interface CopyButtonProps {
  text: string;
}

const BASE = "/api/ai/chat";
const TITLE_BASE = "/api/ai/title";
// What was in the box when a signed-out send went to sign in. Flame leaves
// this page for the sign-in one, so it is put back when the page returns.
let heldDraft = "";
// Everyone's model. Staff may pick another per chat (src/lib/aiModels.ts).
const MODEL = DEFAULT_AI_MODEL;
const MAX_CONTEXT = 15;
const STORAGE_KEY = "flame_chats";
const RAIL_KEY = "flame_ai_rail";

const PLACEHOLDERS = [
  "How do I make a steak?",
  "Can you help me with my homework?",
  "What does this image say?",
  "Teach me how to code in Javascript",
  "Can you help me with my quadratics?",
  "What can you do?",
  "What's 2 + 2?",
  "How do quantum processors work?",
  "Write me an essay about the ocean",
  "Can you find potential bugs in my code?",
  "What is a language compiler?",
  "Explain the theory of relativity simply",
  "Write a Python script to rename files in bulk",
  "What's the difference between TCP and UDP?",
  "Help me write a cover letter",
  "How does the stock market work?",
  "What are the best practices for REST APIs?",
  "Summarize the French Revolution",
  "How do I center a div in CSS?",
  "What causes a rainbow?",
  "Write a regex to validate an email address",
  "What's the fastest sorting algorithm?",
  "Help me debug this error",
  "How do black holes form?",
  "Write unit tests for my function",
  "What's the difference between RAM and storage?",
  "Explain recursion with an example",
  "How do I negotiate a salary?",
  "What is machine learning?",
  "Translate this to Spanish",
  "What are some good habits to build?",
  "How does GPS work?",
  "Write a SQL query to find duplicates",
  "What is the Pythagorean theorem?",
  "How do I start learning guitar?",
  "What's the best way to learn a new language?",
  "Explain how HTTPS works",
  "Write a bedtime story about a dragon",
  "What is the meaning of life?",
  "How do vaccines work?",
];


const SUGGESTIONS = [
  {
    prompt: "Explain quantum computing in simple terms",
    icon: <Atom size={20} />,
    title: "Explain quantum computing",
    sub: "in simple terms",
  },
  {
    prompt: "Write a Python function to parse JSON from an API",
    icon: <Copy size={20} />,
    title: "Python JSON parser",
    sub: "from an API endpoint",
  },
  {
    prompt: "Give me 5 creative startup ideas in the AI space",
    icon: <Lightbulb size={20} />,
    title: "Creative startup ideas",
    sub: "in the AI space",
  },
  {
    prompt: "Write a short, dark sci-fi story about a rogue AI",
    icon: <Bot size={20} />,
    title: "Dark sci-fi story",
    sub: "about a rogue AI",
  },
];

function generateId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function escHtml(str: string) {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

interface ChatMessage {
  role: "user" | "assistant";
  content: string;
  images?: string[];
  // An answer's: what the model thought, when the provider sent it, and how
  // long the answer took. Older answers have neither.
  reasoning?: string;
  thoughtMs?: number;
}

interface Chat {
  id: string;
  title: string;
  messages: ChatMessage[];
  model: string;
  createdAt: number;
}

interface AiUsage {
  tier: "free" | "premium" | "staff" | "owner" | "co-owner";
  day: string;
  requests: number;
  limit: number;
  remaining: number;
  inputChars: number;
  images: number;
  resetAt: string;
}

function formatResetTime(resetAt: string) {
  const date = new Date(resetAt);
  if (Number.isNaN(date.getTime())) return "soon";
  return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function loadChats(): Chat[] {
  return readJson<Chat[]>(STORAGE_KEY, []);
}

function saveChats(chats: Chat[]) {
  try {
    writeJson(STORAGE_KEY, chats);
  } catch {
    return null;
  }
}

function getMd() {
  if (!window.markdownit) return null;
  return window.markdownit({
    html: false,
    // <br />, <hr /> and <img ... /> rather than <br>, <hr>, <img>: this string
    // goes to innerHTML, which on the SVG build is an XML parse, and an
    // unclosed void tag throws and takes the whole page down.
    xhtmlOut: true,
    linkify: true,
    typographer: true,
    highlight(str: string, lang: string) {
      if (lang && window.hljs?.getLanguage(lang)) {
        try {
          return fenceHtml(
            window.hljs.highlight(str, { language: lang, ignoreIllegals: true }).value,
            lang,
          );
        } catch {
          return null;
        }
      }
      return fenceHtml(escapeHtml(str), lang);
    },
  });
}

function renderMarkdownToEl(text: string, target: HTMLElement) {
  const md = getMd();
  if (!md) {
    target.textContent = text;
    return;
  }
  try {
    target.innerHTML = md.render(text);
  } catch (err) {
    // A reply the markup parser refuses still has to show. Plain text beats
    // an "Uh oh" for the whole interface.
    console.error("[assistant] markdown render failed", err);
    target.textContent = text;
    return;
  }
  if (window.renderMathInElement) {
    window.renderMathInElement(target, {
      delimiters: [
        { left: "$$", right: "$$", display: true },
        { left: "$", right: "$", display: false },
      ],
      throwOnError: false,
    });
  }
  target.querySelectorAll("pre.hljs").forEach((pre: Element) => {
    if (pre.parentElement?.classList.contains("code-block-container")) return;
    const wrapper = document.createElement("div");
    wrapper.className = "code-block-container";
    const codeEl = pre.querySelector("code");
    let lang = "text";
    if (codeEl) {
      const lc = Array.from(codeEl.classList).find((c) =>
        c.startsWith("language-"),
      );
      if (lc) lang = lc.replace("language-", "");
    }
    const topBar = document.createElement("div");
    topBar.className = "code-block-top-bar";
    const langSpan = document.createElement("span");
    langSpan.className = "code-block-language";
    langSpan.textContent = lang;
    const copyBtn = document.createElement("button");
    copyBtn.className = "code-block-copy-button";
    copyBtn.innerHTML = `<span class="copy-text">Copy</span>`;
    wrapper.dataset.code = codeEl ? codeEl.innerText : "";
    topBar.appendChild(langSpan);
    topBar.appendChild(copyBtn);
    pre.parentNode?.insertBefore(wrapper, pre);
    wrapper.appendChild(topBar);
    wrapper.appendChild(pre);
    (pre as HTMLElement).className = "code-block-pre";
  });
  // The message column clips overflow-x, so a table wider than it needs its
  // own scroller; a bare display:block table would stop filling the width.
  target.querySelectorAll("table").forEach((table) => {
    const wrap = document.createElement("div");
    wrap.className = "asst-table-scroll";
    table.replaceWith(wrap);
    wrap.appendChild(table);
  });
}

function MarkdownContent({ content }: { content: string }) {
  const ref = useRef<HTMLDivElement>(null);
  // The libraries are fetched on demand; until they arrive the text shows
  // plain, and this re-renders it once they have.
  const [libsReady, setLibsReady] = useState(() =>
    Boolean(window.markdownit && window.hljs && window.renderMathInElement),
  );
  useEffect(() => {
    if (libsReady) return;
    let alive = true;
    void loadAssistantLibs().then(() => {
      if (alive) setLibsReady(true);
    });
    return () => {
      alive = false;
    };
  }, [libsReady]);
  useEffect(() => {
    if (ref.current) renderMarkdownToEl(content, ref.current);
  }, [content, libsReady]);
  return <div ref={ref} className="message-content ai-content" />;
}

function groupChatsByDate(chats: Chat[], filter: string) {
  const filtered = filter
    ? chats.filter((c) => c.title.toLowerCase().includes(filter.toLowerCase()))
    : chats;
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  const yStart = new Date(todayStart);
  yStart.setDate(yStart.getDate() - 1);
  const wStart = new Date(todayStart);
  wStart.setDate(wStart.getDate() - 7);
  const sections: { label: string; items: Chat[] }[] = [
    { label: "Today", items: [] },
    { label: "Yesterday", items: [] },
    { label: "Last 7 days", items: [] },
    { label: "Older", items: [] },
  ];
  filtered.forEach((c) => {
    if (c.createdAt >= todayStart.getTime()) sections[0].items.push(c);
    else if (c.createdAt >= yStart.getTime()) sections[1].items.push(c);
    else if (c.createdAt >= wStart.getTime()) sections[2].items.push(c);
    else sections[3].items.push(c);
  });
  return sections.filter((s) => s.items.length > 0);
}

// Copies the answer's markdown source from props. Looking the rendered node up
// with document.querySelectorAll cannot work here (the app lives in a closed
// shadow root), and the rendered text would carry KaTeX's hidden MathML twin.
function CopyButton({ text }: CopyButtonProps) {
  const [isCopied, setIsCopied] = useState(false);

  const handleCopy = () => {
    void copyText(text).then((ok) => {
      if (!ok) return;
      setIsCopied(true);
      setTimeout(() => setIsCopied(false), 2000);
    });
  };

  return (
    <button
      className="act-btn"
      title={isCopied ? "Copied!" : "Copy"}
      onClick={handleCopy}
    >
      {isCopied ? <Check size={13} /> : <Copy size={13} />}
    </button>
  );
}

// Lattice has the same clock, but importing it would ship that Fern-only
// module to Flame.
function clock(ms: number) {
  const tenths = Math.floor(ms / 100);
  return tenths < 600
    ? `${(tenths / 10).toFixed(1)}s`
    : `${Math.floor(tenths / 600)}m ${((tenths % 600) / 10).toFixed(1)}s`;
}

// "Thinking" and a running clock while an answer is on its way (no `ms`), then
// "Thought for 3.2s" over the answer, opening onto the model's reasoning when
// the provider sent any. After React Bits' ThoughtLine, on this app's tokens
// and icons and with none of its code.
function ThoughtLine({ ms, reasoning }: { ms?: number; reasoning?: string }) {
  const time = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const working = ms === undefined;

  // The clock writes its own text: ten renders a second for a number would be
  // ten renders of the page around it.
  useLayoutEffect(() => {
    const el = time.current;
    if (!working || !el) return;
    const from = performance.now();
    const timer = setInterval(() => {
      // Not while its tab is behind another one: nothing can see it.
      if (el.offsetParent) el.textContent = clock(performance.now() - from);
    }, 100);
    return () => clearInterval(timer);
  }, [working]);

  const line = "inline-flex items-center gap-1.5 text-xs font-medium text-(--text-muted)";
  if (working)
    return (
      <span role="status" className={line}>
        <Sparkles size={14} aria-hidden="true" />
        <span className="shimmer">Thinking</span>
        <span ref={time} aria-hidden="true" className="tabular-nums">
          0.0s
        </span>
      </span>
    );

  const head = (
    <>
      <Sparkles size={14} aria-hidden="true" />
      {`Thought for ${clock(ms)}`}
      {reasoning && (
        <motion.span animate={{ rotate: open ? 180 : 0 }} className="flex">
          <ChevronDown size={14} aria-hidden="true" />
        </motion.span>
      )}
    </>
  );
  // The `!`s: the page's own `.assistant-root *` reset zeroes margin and
  // padding, and it is not in a layer, so a plain utility loses to it.
  return (
    <div className="mb-2!">
      {reasoning ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          className={`${line} transition-colors hover:text-(--text)`}
        >
          {head}
        </button>
      ) : (
        <span className={line}>{head}</span>
      )}
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            className="overflow-hidden"
          >
            <div className="whitespace-pre-wrap pt-1.5! pl-5! text-xs leading-relaxed text-(--text-muted)">
              {reasoning}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

// Fern's layout: the same markup, with these rules after the page's own in the
// same <style>. Each selector is at least as specific as the one it replaces,
// so the order alone decides. A separate string, appended only in a Fern build,
// so that the text Flame renders never changes. Inside Fern's panel --bg is
// already the panel's colour, which is why the page surfaces are left alone.
const FERN_CSS = `
        #asst-sidebar, .asst-sidebar-header, .asst-sidebar-bottom, .asst-header, .asst-new-chat-btn, .asst-sidebar-search input, .asst-usage-panel, .user-content, .asst-chip, .asst-input-box, .asst-scroll-btn, .asst-send-btn.stop, .code-block-container, .code-block-top-bar, .ai-content h1, .ai-content blockquote, .ai-content table, .ai-content th, .ai-content img { border: none; }
        .asst-new-chat-btn, .asst-chat-item, .asst-sidebar-search input, .asst-tier, .asst-chip, .asst-header-btn, .act-btn, .asst-input-btn, .asst-send-btn, .code-block-copy-button { border-radius: var(--radius-chip, 9999px); }
        .asst-chat-icon, .asst-chat-action-btn, .asst-search-wrap .asst-search-icon, .asst-section-label, .asst-no-chats, .asst-tier, .asst-usage-grid, .asst-usage-reset, .asst-chip-icon, .asst-input-footer, .code-block-language, .code-block-copy-button, .ai-content blockquote { color: var(--text-muted); }
        .asst-sidebar-logo img, .asst-chip-sub, .mobile-sidebar .asst-rail-toggle { display: none; }

        #asst-sidebar { width: 264px; max-width: 100%; overflow: hidden; }
        .asst-sidebar-header { flex-wrap: wrap; gap: 6px; padding: 12px 10px 4px; }
        .asst-sidebar-logo { flex: 1; min-width: 0; padding-left: 10px; white-space: nowrap; }
        .asst-new-chat-btn { width: 100%; height: 36px; padding: 0 6px 0 10px; gap: 9px; justify-content: flex-start; color: var(--text); font-size: 13px; font-family: inherit; white-space: nowrap; }
        .asst-sidebar-search { padding: 4px 10px 6px; }
        .asst-sidebar-search input { height: 36px; padding: 0 14px 0 32px; background: var(--bg-2); color: var(--bright-text); font-size: 13px; transition: background-color 0.15s; }
        .asst-sidebar-search input::placeholder, .asst-textarea::placeholder { color: var(--text-muted); }
        .asst-sidebar-search input:focus, .asst-input-box:focus-within { background: color-mix(in srgb, var(--bg-3) 60%, var(--bg-2)); }
        .asst-chats-list { padding: 0 10px 8px; }
        .asst-section-label { padding: 14px 10px 6px; font-size: 11px; font-weight: 500; letter-spacing: 0; text-transform: none; }
        .asst-section-label, .asst-input-footer { opacity: 1; }
        .asst-chat-item { height: 36px; margin-bottom: 2px; padding: 0 6px 0 10px; }
        .asst-new-chat-btn:hover, .asst-chat-item:hover { background: color-mix(in srgb, var(--accent) 10%, transparent); }
        .asst-chat-item.active { background: var(--bg-3); }
        .asst-usage-panel { padding: 12px 14px; border-radius: 1.25rem; }
        .asst-header-btn, .act-btn, .asst-input-btn { color: var(--text); }
        .asst-header-btn:hover, .act-btn:hover, .asst-input-btn:hover, .code-block-copy-button:hover { background: var(--bg-3); color: var(--bright-text); }

        .asst-rail-collapsed #asst-sidebar.desktop-sidebar { width: 56px; }
        .asst-rail-collapsed .desktop-sidebar .asst-sidebar-header { flex-direction: column; flex-wrap: nowrap; padding: 12px 0 0; }
        .asst-rail-collapsed .desktop-sidebar .asst-new-chat-btn { width: 36px; padding: 0; justify-content: center; }
        .asst-rail-collapsed .desktop-sidebar :is(.asst-sidebar-logo, .asst-new-chat-label, .asst-sidebar-search, .asst-chats-list, .asst-sidebar-bottom) { display: none; }
        @media (prefers-reduced-motion: no-preference) {
          #asst-sidebar.desktop-sidebar { transition: width 0.25s cubic-bezier(0.2, 0, 0, 1); }
        }

        .asst-messages-inner, .asst-input-inner { max-width: 48rem; }
        .user-content { padding: 10px 16px; background: var(--bg-2); border-radius: min(1.5rem, calc(var(--radius-pill, 9999px) + 4px)); }
        .asst-suggestions { display: flex; flex-wrap: wrap; justify-content: center; max-width: 36rem; }
        .asst-chip { display: flex; align-items: center; gap: 8px; height: 36px; padding: 0 14px; background: var(--bg-2); white-space: nowrap; }
        .asst-chip-icon { display: flex; margin-bottom: 0; }
        .asst-chip-icon svg { width: 16px; height: 16px; }
        .asst-input-box, .asst-scroll-btn { box-shadow: 0 1px 3px rgb(0 0 0 / 0.6); }
        .asst-input-box { padding: 8px 8px 8px 20px; border-radius: min(1.75rem, calc(var(--radius-pill, 9999px) + 4px)); transition: background-color 0.2s; }
        .asst-send-btn { color: #000; }

        .ai-content blockquote, .asst-table-scroll { background: var(--bg-2); border-radius: 1.25rem; }
        .ai-content code:not(pre code) { background: var(--bg-3); border-radius: 8px; color: var(--bright-text); }
        .code-block-container { border-radius: 1.5rem; }
        .code-block-pre, .asst-table-scroll { scrollbar-width: thin; }

        @media (min-width: 640px) and (max-width: 767px) {
          .desktop-sidebar { display: flex !important; }
          #asst-sidebar.desktop-sidebar { position: relative; }
          .mobile-sidebar, .asst-sidebar-toggle, .assistant-root > .fixed { display: none !important; }
        }
        @media (max-width: 639px) {
          #asst-sidebar.mobile-sidebar { max-width: calc(100% - 3rem); border-radius: 0 1.5rem 1.5rem 0; }
          .asst-input-area { padding: 0 10px 10px; }
          .user-content { max-width: 88%; }
          .user-image-preview { max-width: min(260px, 100%); }
        }
      `;

export default function Assistant() {
  // Started on open rather than on the first message, so the libraries are
  // usually there before a reply has finished streaming.
  useEffect(() => {
    void loadAssistantLibs();
  }, []);
  const [chats, setChats] = useState<Chat[]>(() => {
    const loaded = loadChats();
    if (loaded.length === 0) {
      const first: Chat = {
        id: generateId(),
        title: "New Chat",
        messages: [],
        model: MODEL,
        createdAt: Date.now(),
      };
      saveChats([first]);
      return [first];
    }
    return loaded;
  });
  const [activeChatId, setActiveChatId] = useState<string>(() => {
    const loaded = loadChats();
    return loaded.length > 0 ? loaded[0].id : "";
  });
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [searchFilter, setSearchFilter] = useState("");
  const [inputText, setInputText] = useState(heldDraft);
  const [pendingImages, setPendingImages] = useState<string[]>([]);
  const [isGenerating, setIsGenerating] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [streamingContent, setStreamingContent] = useState<string | null>(null);
  const [showTyping, setShowTyping] = useState(false);
  // Fern only: what its loader shows under the conversation. It goes when the
  // answer lands (the answer's thought line has the time); a failure stays,
  // as the cross, until the next question or chat.
  const [think, setThink] = useState<LatticeStatus | null>(null);
  const [showScrollBtn, setShowScrollBtn] = useState(false);
  const [usage, setUsage] = useState<AiUsage | null>(null);
  const [myUsername, setMyUsername] = useState("");
  const [placeholder] = useState(
    () => PLACEHOLDERS[Math.floor(Math.random() * PLACEHOLDERS.length)],
  );
  // Fern's conversation rail, open or folded to icons. With nothing stored it
  // starts folded on a narrow window, where the shell's own sidebar has
  // already taken most of the width the message column needs.
  const [railOpen, setRailOpen] = useState(() => {
    if (!__FERN__) return true;
    const stored = readJson<unknown>(RAIL_KEY, null);
    return typeof stored === "boolean" ? stored : window.innerWidth >= 1024;
  });
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();

  const abortRef = useRef<AbortController | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  const activeChat = chats.find((c) => c.id === activeChatId) ?? null;
  // Daily AI limits, enforced here so a reply is blocked before it is ever
  // sent: Owner Flameboy unlimited, Co-Owner Phantom 15/day, everyone else
  // 5/day. Username wins over the usage tier, and the frontend numbers win
  // over the server's limit (an older backend may still report Phantom 20);
  // the backend blocks too, this just stops the send first.
  const dailyLimit =
    /^flameboy$/i.test(myUsername) || usage?.tier === "owner" || usage?.tier === "staff"
      ? Infinity
      : /^phantom$/i.test(myUsername) || usage?.tier === "co-owner"
        ? 15
        : 5;
  const isUnlimited = dailyLimit === Infinity;
  const isPlusUser = dailyLimit === 15;
  const usedToday = usage?.requests ?? 0;
  const remainingToday = isUnlimited ? Infinity : Math.max(0, dailyLimit - usedToday);
  const limitReached = !isUnlimited && usage !== null && usedToday >= dailyLimit;
  const limitMessage = `Daily AI limit reached (${dailyLimit} messages/day)`;

  useEffect(() => {
    if (activeChat) setMessages(activeChat.messages);
    else setMessages([]);
  }, [activeChatId, chats, activeChat]);

  useEffect(() => {
    let cancelled = false;
    // Only an account has a count. Read again on a sign-in or sign-out: Fern
    // signs in with a dialog over this page, which stays mounted.
    const load = () => {
      if (!getSessionToken()) {
        setUsage(null);
        setMyUsername("");
        return;
      }
      getMe()
        .then((me) => {
          if (!cancelled) setMyUsername(me?.username ?? "");
        })
        .catch(() => null);
      fetch("/api/ai/usage", { headers: authHeaders() })
        .then(async (res) => {
          const data = await res.json().catch(() => null);
          if (!cancelled && res.ok && data) setUsage(data);
        })
        .catch(() => null);
    };
    load();
    window.addEventListener("flame:session", load);
    return () => {
      cancelled = true;
      window.removeEventListener("flame:session", load);
    };
  }, []);


  const generateTitle = useCallback(
    async (chatId: string, fallbackTitle: string, message: string, reply: string) => {
      try {
        const response = await fetch(TITLE_BASE, {
          method: "POST",
          headers: authHeaders(true),
          body: JSON.stringify({ message, reply }),
        });
        const data = await response.json().catch(() => ({}));
        const title = typeof data?.title === "string" ? data.title.trim() : "";
        if (!response.ok || !title) return;
        setChats((prev) => {
          // The user may have renamed or deleted the chat while this ran;
          // only the placeholder title is ours to replace.
          const next = prev.map((c) =>
            c.id === chatId && c.title === fallbackTitle ? { ...c, title } : c,
          );
          saveChats(next);
          return next;
        });
      } catch {
        // The truncated first message stays as the title.
      }
    },
    [],
  );

  const persistChats = useCallback((updated: Chat[]) => {
    setChats(updated);
    saveChats(updated);
  }, []);

  const createChat = useCallback(
    (model = MODEL) => {
      const chat: Chat = {
        id: generateId(),
        title: "New Chat",
        messages: [],
        model,
        createdAt: Date.now(),
      };
      return chat;
    },
    [],
  );

  const switchChat = useCallback((id: string) => {
    setActiveChatId(id);
    setStreamingContent(null);
    setShowTyping(false);
    if (__FERN_BRAND__) setThink(null);
    setSidebarOpen(false);
  }, []);

  const deleteChat = useCallback(
    (id: string) => {
      setChats((prev) => {
        const next = prev.filter((c) => c.id !== id);
        saveChats(next);
        if (activeChatId === id) {
          setActiveChatId(next.length ? next[0].id : "");
        }
        return next;
      });
    },
    [activeChatId],
  );

  const renameChat = useCallback(async (id: string, current: string) => {
    const title = (
      await promptDialog({
        title: "Rename Chat",
        placeholder: "Chat name...",
        defaultValue: current,
        confirmText: "Rename",
        required: true,
      })
    )?.trim();
    if (!title) return;
    setChats((prev) => {
      const next = prev.map((c) => (c.id === id ? { ...c, title } : c));
      saveChats(next);
      return next;
    });
  }, []);

  const scrollToBottom = useCallback((smooth = true) => {
    const c = messagesContainerRef.current;
    if (c)
      c.scrollTo({ top: c.scrollHeight, behavior: smooth ? "smooth" : "auto" });
  }, []);

  const handleScroll = useCallback(() => {
    const c = messagesContainerRef.current;
    if (!c) return;
    const away = c.scrollTop + c.clientHeight < c.scrollHeight - 120;
    setShowScrollBtn(away && c.scrollHeight > c.clientHeight);
  }, []);

  const startAiResponse = useCallback(
    async (userText: string, images: string[]) => {
      if (isGenerating) return;
      // Blocked at the daily limit: no request is made at all.
      if (limitReached) {
        setStreamingContent(`__error__:${limitMessage}. Try again tomorrow.`);
        return;
      }
      setIsGenerating(true);
      setShowTyping(true);
      if (__FERN_BRAND__) setThink("working");
      setStreamingContent(null);
      abortRef.current = new AbortController();

      let chatId = activeChatId;
      let currentChats = chats;

      if (!chatId) {
        const newChat = createChat();
        currentChats = [newChat, ...chats];
        chatId = newChat.id;
        setActiveChatId(chatId);
        persistChats(currentChats);
      }

      const chat = currentChats.find((c) => c.id === chatId)!;

      setTimeout(() => scrollToBottom(), 50);

      let fullResponse = "";
      const startedAt = performance.now();
      try {
        const historySlice = (chat.messages || [])
          .slice(-MAX_CONTEXT)
          .map((m) => {
            if (m.images && m.images.length > 0) {
              return {
                role: m.role,
                content: [
                  ...m.images.map((url) => ({
                    type: "image_url",
                    image_url: { url },
                  })),
                  ...(m.content ? [{ type: "text", text: m.content }] : []),
                ],
              };
            }
            return { role: m.role, content: m.content };
          });

        const currentUserMessage =
          images.length > 0
            ? {
                role: "user",
                content: [
                  ...images.map((url) => ({
                    type: "image_url",
                    image_url: { url },
                  })),
                  ...(userText ? [{ type: "text", text: userText }] : []),
                ],
              }
            : { role: "user", content: userText };

        const response = await gatedFetch(BASE, {
          method: "POST",
          headers: authHeaders(true),
          signal: abortRef.current.signal,
          body: JSON.stringify({
            // Says this build can show the day's puzzle (lib/check.ts).
            chk: "",
            model: chatModel(chat.model, isUnlimited),
            messages: [...historySlice, currentUserMessage],
            // The browser's id: accounts on one browser share a ceiling,
            // and a build on another origin has no cookie to carry it.
            did: readDidSync() || undefined,
          }),
        });

        if (response.ok) recordAiMessage();
        const responseText = await response.text();
        const data = responseText ? JSON.parse(responseText) : {};

        if (data?.usage) setUsage(data.usage);
        if (!response.ok) {
          // The backend's own limit block: pin the local count at the limit
          // so the composer disables without a refresh.
          if (response.status === 429 && !isUnlimited)
            setUsage((prev) =>
              prev ? { ...prev, requests: Math.max(prev.requests, dailyLimit) } : prev,
            );
          throw new Error(data?.error || "API Error");
        }
        // Count this reply locally when the server sent no fresh usage, so
        // the limit is hit in this tab without reloading.
        if (!data?.usage && !isUnlimited)
          setUsage((prev) => (prev ? { ...prev, requests: prev.requests + 1 } : prev));

        setShowTyping(false);
        // The answer carries how long it took now, so the loader just goes.
        if (__FERN_BRAND__) setThink(null);
        const thoughtMs = Math.round(performance.now() - startedAt);
        const reasoning =
          typeof data.reasoning === "string" && data.reasoning.trim()
            ? data.reasoning
            : undefined;

        if (typeof data.content === "string" && data.content.trim()) {
          fullResponse = data.content;
        } else {
          throw new Error("Empty response");
        }

        setStreamingContent(fullResponse);
        setTimeout(() => scrollToBottom(), 50);

        const isFirstExchange = chat.messages.length === 0 && !!userText;
        // Shown until the title model answers, and kept if it never does.
        const fallbackTitle =
          userText.length > 40 ? userText.slice(0, 40) + "…" : userText;
        setChats((prev) => {
          const next = prev.map((c) => {
            if (c.id !== chatId) return c;
            const updatedMessages: ChatMessage[] = [
              ...c.messages,
              { role: "user", content: userText, images },
              { role: "assistant", content: fullResponse, reasoning, thoughtMs },
            ];
            const newTitle = isFirstExchange ? fallbackTitle : c.title;
            return { ...c, messages: updatedMessages, title: newTitle };
          });
          saveChats(next);
          return next;
        });
        setStreamingContent(null);
        if (isFirstExchange) {
          void generateTitle(chatId, fallbackTitle, userText, fullResponse);
        }
      } catch (err: any) {
        setShowTyping(false);
        // A stop is not a failure: the loader just goes.
        if (__FERN_BRAND__) setThink(err.name !== "AbortError" ? "error" : null);
        if (err.name !== "AbortError") {
          setStreamingContent(`__error__:${err.message}`);
        } else if (fullResponse) {
          setStreamingContent(fullResponse);
        } else {
          setStreamingContent("__stopped__");
        }
        setChats((prev) => {
          const next = prev.map((c) => {
            if (c.id !== chatId) return c;
            const msgs: ChatMessage[] = [...c.messages];
            if (fullResponse) {
              msgs.push({ role: "user", content: userText, images });
              msgs.push({ role: "assistant", content: fullResponse });
            }
            return { ...c, messages: msgs };
          });
          saveChats(next);
          return next;
        });
      } finally {
        setIsGenerating(false);
        abortRef.current = null;
        setTimeout(() => scrollToBottom(), 100);
      }
    },
    [
      isGenerating,
      isUnlimited,
      limitReached,
      limitMessage,
      dailyLimit,
      activeChatId,
      chats,
      createChat,
      generateTitle,
      persistChats,
      scrollToBottom,
    ],
  );

  const askSignIn = useCallback(() => {
    // Fern signs in with a dialog the shell draws; asking the shell for the
    // login address opens it and leaves this tab where it is.
    if (__FERN__ && window.__flameNavigate) window.__flameNavigate(SCHEME + "login");
    else navigate(`/login?next=${encodeURIComponent("/assistant")}`);
  }, [navigate]);

  const sendMessage = useCallback(async () => {
    if (isGenerating) {
      abortRef.current?.abort();
      return;
    }
    const text = inputText.trim();
    const images = [...pendingImages];
    if (!text && images.length === 0) return;
    // The server answers accounts only. Nothing is sent, and what was typed
    // stays in the box.
    if (!getSessionToken()) {
      heldDraft = inputText;
      return askSignIn();
    }
    // At the daily limit the AI is blocked from replying: nothing is sent
    // and what was typed stays in the box. Usage is re-read first so a
    // count from another tab or device still blocks here.
    if (limitReached) return;
    try {
      const [me, res] = await Promise.all([
        getMe().catch(() => null),
        fetch("/api/ai/usage", { headers: authHeaders() }),
      ]);
      const fresh = res.ok ? await res.json().catch(() => null) : null;
      if (me?.username) setMyUsername(me.username);
      if (fresh) {
        setUsage(fresh);
        const name = me?.username ?? myUsername;
        const limit =
          /^flameboy$/i.test(name) || fresh.tier === "owner" || fresh.tier === "staff"
            ? Infinity
            : /^phantom$/i.test(name) || fresh.tier === "co-owner"
              ? 15
              : 5;
        if (limit !== Infinity && (fresh.requests ?? 0) >= limit) return;
      }
    } catch {
      // Usage unreadable: the local count above already had its say, and
      // the backend still enforces its own limit.
    }
    heldDraft = "";

    if (!activeChatId) {
      const newChat = createChat();
      persistChats([newChat, ...chats]);
      setActiveChatId(newChat.id);
    }

    setMessages((prev) => [...prev, { role: "user", content: text, images }]);
    setInputText("");
    setPendingImages([]);
    if (textareaRef.current) textareaRef.current.style.height = "auto";
    setTimeout(() => scrollToBottom(), 50);
    startAiResponse(text, images);
  }, [
    isGenerating,
    inputText,
    pendingImages,
    activeChatId,
    chats,
    createChat,
    persistChats,
    scrollToBottom,
    startAiResponse,
    askSignIn,
    limitReached,
    myUsername,
  ]);

  // An address can carry a question as ?q= (the new tab page used to have a
  // button that did). It is sent as a typed one would be, in a conversation
  // of its own.
  const asked = (searchParams.get("q") ?? "").trim();
  // The question and the chat it goes in, from the tick that takes it off the
  // route until a render whose closures have that chat as the active one:
  // startAiResponse writes to the chat it closed over, so it cannot be called
  // in the tick that makes the chat.
  const handoff = useRef<{ text: string; chatId: string } | null>(null);
  useEffect(() => {
    if (!asked && !handoff.current) return;
    // In a timer that the cleanup cancels: development runs an effect twice on
    // mount, and this leaves only the second run's timer to fire.
    const timer = setTimeout(() => {
      if (asked) {
        // Off the route before anything is sent, so a reload or Back has
        // nothing to ask again. The router applies this as a transition, which
        // can land after the state set below; until it does this branch only
        // repeats itself, and nothing is sent while the route still has ?q=.
        navigate("/assistant", { replace: true });
        if (isGenerating) {
          // Enter during a reply stops it. Left in the box instead.
          setInputText(asked);
          return;
        }
        if (!getSessionToken() || limitReached) {
          // Signed out, or at the daily limit, it would only be refused.
          // In the box instead of sent.
          setInputText(asked);
          return;
        }
        let chatId = activeChatId;
        if (!activeChat || activeChat.messages.length > 0) {
          const chat = createChat(activeChat?.model);
          persistChats([chat, ...chats]);
          setActiveChatId(chat.id);
          chatId = chat.id;
        }
        handoff.current = { text: asked, chatId };
        return;
      }
      const ask = handoff.current;
      if (!ask || ask.chatId !== activeChatId) return;
      handoff.current = null;
      setMessages((prev) => [
        ...prev,
        { role: "user", content: ask.text, images: [] },
      ]);
      void startAiResponse(ask.text, []);
    }, 0);
    return () => clearTimeout(timer);
  }, [
    asked,
    isGenerating,
    activeChatId,
    activeChat,
    chats,
    navigate,
    createChat,
    persistChats,
    startAiResponse,
    limitReached,
  ]);

  // Staff only: the picker sets the open chat's model, and a new chat starts
  // with it. With no chat open, picking one makes one.
  const setChatModel = (model: string) => {
    if (!activeChat) {
      const chat = createChat(model);
      persistChats([chat, ...chats]);
      setActiveChatId(chat.id);
      return;
    }
    persistChats(chats.map((c) => (c.id === activeChat.id ? { ...c, model } : c)));
  };

  const toggleRail = () => {
    setRailOpen(!railOpen);
    try {
      writeJson(RAIL_KEY, !railOpen);
    } catch {
      // Full or blocked storage: the rail still folds for this visit.
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // A phone keyboard has no Shift+Enter, so on touch Enter is the newline
    // and the send button sends.
    if (e.key === "Enter" && !e.shiftKey && !window.matchMedia("(hover: none)").matches) {
      e.preventDefault();
      sendMessage();
    }
  };

  const handleInput = () => {
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
      textareaRef.current.style.height =
        Math.min(textareaRef.current.scrollHeight, 160) + "px";
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    files.forEach((file) => {
      if (!file.type.startsWith("image/")) return;
      const reader = new FileReader();
      reader.onload = (ev) => {
        setPendingImages((prev) => [...prev, ev.target?.result as string]);
      };
      reader.readAsDataURL(file);
    });
    e.target.value = "";
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of Array.from(items)) {
      if (item.type.startsWith("image/")) {
        const file = item.getAsFile();
        if (!file) continue;
        const reader = new FileReader();
        reader.onload = (ev) =>
          setPendingImages((prev) => [...prev, ev.target?.result as string]);
        reader.readAsDataURL(file);
      }
    }
  };

  const handleCodeCopy = (e: React.MouseEvent<HTMLDivElement>) => {
    const btn = (e.target as HTMLElement).closest(
      ".code-block-copy-button",
    ) as HTMLButtonElement | null;
    if (!btn) return;
    const container = btn.closest(
      ".code-block-container",
    ) as HTMLElement | null;
    if (!container) return;
    // The button is built by renderMarkdownToEl as a bare "Copy" label, so the
    // feedback is the label text plus a class; there is no icon element.
    void copyText(container.dataset.code || "").then((ok) => {
      if (!ok) return;
      const text = btn.querySelector(".copy-text");
      if (text) text.textContent = "Copied!";
      btn.classList.add("copied");
      setTimeout(() => {
        if (text) text.textContent = "Copy";
        btn.classList.remove("copied");
      }, 2000);
    });
  };

  const hasContent = inputText.trim() || pendingImages.length > 0;
  const grouped = groupChatsByDate(chats, searchFilter);

  const renderMessage = (msg: ChatMessage, i: number) => {
    if (msg.role === "user") {
      return (
        <motion.div
          key={i}
          initial={{ opacity: 0, y: 20, scale: 0.95 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ type: "spring", stiffness: 500, damping: 30 }}
          className="message user-message"
        >
          <div className="message-content user-content show">
            {msg.images?.map((src, j) => (
              <motion.img
                key={j}
                initial={{ opacity: 0, scale: 0.8 }}
                animate={{ opacity: 1, scale: 1 }}
                transition={{ delay: j * 0.05, type: "spring", stiffness: 400 }}
                src={src}
                className="user-image-preview"
                alt=""
              />
            ))}
            {msg.content && (
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ delay: 0.1 }}
              >
                {msg.content}
              </motion.div>
            )}
          </div>
        </motion.div>
      );
    }
    return (
      <motion.div
        key={i}
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ type: "spring", stiffness: 500, damping: 30 }}
        className="message ai-message flex flex-col"
      >
        {msg.thoughtMs !== undefined && (
          <ThoughtLine ms={msg.thoughtMs} reasoning={msg.reasoning} />
        )}
        <MarkdownContent content={msg.content} />
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ delay: 0.2 }}
          className="message-actions-row show"
        >
          <CopyButton text={msg.content} />
        </motion.div>
      </motion.div>
    );
  };

  const sidebarContent = (
    <>
      <div className="asst-sidebar-header">
        <div className="asst-sidebar-logo">
          <img src={assetUrl("assets/img/fav.png")} height={18} width={18} alt="" />
          {`${NAME} `}<span style={{ color: "var(--accent)" }}>AI</span>
        </div>
        {__FERN__ && (
          <button
            className="asst-header-btn asst-rail-toggle"
            aria-label={railOpen ? "Collapse chat list" : "Expand chat list"}
            title={railOpen ? "Collapse chat list" : "Expand chat list"}
            onClick={toggleRail}
          >
            {railOpen ? <PanelLeftClose size={16} /> : <PanelLeftOpen size={16} />}
          </button>
        )}
        <motion.button
          whileHover={{ scale: 1.05 }}
          whileTap={{ scale: 0.95 }}
          className="asst-new-chat-btn"
          aria-label="New chat"
          title="New chat"
          onClick={() => {
            const chat = createChat(activeChat?.model);
            persistChats([chat, ...chats]);
            setActiveChatId(chat.id);
            setMessages([]);
            setStreamingContent(null);
            setSidebarOpen(false);
          }}
        >
          <Plus size={15} />
          {__FERN__ && <span className="asst-new-chat-label">New chat</span>}
        </motion.button>
      </div>

      <div className="asst-sidebar-search">
        <div className="asst-search-wrap">
          <Search size={12} className="asst-search-icon" />
          <input
            type="text"
            placeholder="Search chats..."
            value={searchFilter}
            onChange={(e) => setSearchFilter(e.target.value)}
          />
        </div>
      </div>

      <div className="asst-chats-list">
        {chats.length === 0 || grouped.length === 0 ? (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            className="asst-no-chats"
          >
            <MessagesSquare size={24} />
            No chats yet.
            <br />
            Start a conversation!
          </motion.div>
        ) : (
          grouped.map((section) => (
            <div key={section.label}>
              <div className="asst-section-label">{section.label}</div>
              {section.items.map((chat, idx) => (
                <motion.div
                  key={chat.id}
                  initial={{ opacity: 0, x: -20 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ delay: idx * 0.03 }}
                  whileHover={{ scale: 1.02 }}
                  whileTap={{ scale: 0.98 }}
                  className={`asst-chat-item${chat.id === activeChatId ? " active" : ""}`}
                >
                  <MessageCircle
                    size={13}
                    className="asst-chat-icon"
                    onClick={() => switchChat(chat.id)}
                  />
                  <span
                    className="asst-chat-title"
                    onClick={() => switchChat(chat.id)}
                  >
                    {chat.title}
                  </span>
                  <div className="asst-chat-actions">
                    <motion.button
                      whileHover={{ scale: 1.1 }}
                      whileTap={{ scale: 0.9 }}
                      className="asst-chat-action-btn"
                      title="Rename"
                      onClick={(e) => {
                        e.stopPropagation();
                        void renameChat(chat.id, chat.title);
                      }}
                    >
                      <Pen size={11} />
                    </motion.button>
                    <motion.button
                      whileHover={{ scale: 1.1 }}
                      whileTap={{ scale: 0.9 }}
                      className="asst-chat-action-btn delete"
                      title="Delete"
                      onClick={async (e) => {
                        e.stopPropagation();
                        // An empty chat has nothing to lose, so it goes
                        // without a question.
                        if (
                          chat.messages.length > 0 &&
                          !(await confirmDialog({
                            title: "Delete chat?",
                            message: `"${chat.title}" and its messages will be gone for good.`,
                            confirmText: "Delete",
                            danger: true,
                          }))
                        )
                          return;
                        deleteChat(chat.id);
                      }}
                    >
                      <Trash2 size={11} />
                    </motion.button>
                  </div>
                </motion.div>
              ))}
            </div>
          ))
        )}
      </div>

      <div className="asst-sidebar-bottom">
        <div className="asst-usage-panel">
          <div className="asst-usage-top">
            <span className="asst-usage-title">
              <Gauge size={13} />
              Usage
            </span>
            <span className={`asst-tier ${isPlusUser || isUnlimited ? "plus" : ""}`}>
              {isUnlimited ? "Owner" : isPlusUser ? "Co-Owner" : "Free"}
            </span>
          </div>
          {!isUnlimited && (
            <div className="asst-usage-meter">
              <span
                style={{
                  width: usage
                    ? `${Math.min(100, (usedToday / dailyLimit) * 100)}%`
                    : "0%",
                }}
              />
            </div>
          )}
          <div className="asst-usage-grid">
            <span>
              {usage
                ? isUnlimited
                  ? `${usedToday} today`
                  : `${usedToday}/${dailyLimit}`
                : "--"}
            </span>
            <span>
              {usage ? (isUnlimited ? "Unlimited" : `${remainingToday} left`) : "--"}
            </span>
            <span>{usage ? `${usage.inputChars.toLocaleString()} chars` : "--"}</span>
            <span>{usage ? `${usage.images} images` : "--"}</span>
          </div>
          <div className="asst-usage-reset">
            Resets {usage ? formatResetTime(usage.resetAt) : "--"}
          </div>
        </div>
      </div>
    </>
  );

  return (
    <>
      <style>{`
        .assistant-root * { box-sizing: border-box; margin: 0; padding: 0; }
        .assistant-root { display: flex; height: 100%; overflow: hidden; background: var(--bg); color: var(--text); }
        .assistant-root body:not(code) { font-family: "figtree normal", "Inter", sans-serif; }
        
        #asst-sidebar {
          width: 250px;
          height: 100%;
          background: var(--bg);
          border-right: 1px solid var(--border-3);
          display: flex;
          flex-direction: column;
          flex-shrink: 0;
          position: relative;
          z-index: 30;
        }
        
        .asst-sidebar-header { padding: 13px 12px 12px; display: flex; align-items: center; justify-content: space-between; border-bottom: 1px solid var(--border-3); flex-shrink: 0; }
        .asst-sidebar-logo { font-size: 15px; font-weight: 700; gap: 5px; display: flex; align-items: center; color: var(--bright-text); }
        .asst-new-chat-btn { width: 30px; height: 30px; border-radius: 15px; border: 1px solid var(--border-2); background: transparent; color: var(--text-2); cursor: pointer; display: flex; align-items: center; justify-content: center; font-size: 15px; transition: all 0.2s; flex-shrink: 0; }
        .asst-new-chat-btn:hover { background: var(--border-3); color: var(--bright-text); }
        .asst-sidebar-search { padding: 10px 14px; flex-shrink: 0; }
        .asst-sidebar-search input { width: 100%; background: var(--bg-3); border: 1px solid var(--border-3); border-radius: 10px; color: var(--text); font-size: 12px; padding: 7px 10px 7px 30px; outline: none; transition: border-color 0.2s; font-family: inherit; }
        .asst-sidebar-search input::placeholder { color: var(--border); }
        .asst-sidebar-search input:focus { border-color: var(--border-2); }
        .asst-search-wrap { position: relative; }
        .asst-search-wrap .asst-search-icon { position: absolute; left: 10px; top: 50%; transform: translateY(-50%); color: var(--text-2); pointer-events: none; }
        .asst-chats-list { flex: 1; overflow-y: auto; padding: 4px 8px; scrollbar-width: thin; scrollbar-color: var(--border-2) transparent; }
        .asst-chats-list::-webkit-scrollbar { width: 6px; }
        .asst-chats-list::-webkit-scrollbar-thumb { background: var(--border-2); border-radius: 10px; }
        .asst-section-label { font-size: 10px; font-weight: 600; letter-spacing: 1px; text-transform: uppercase; color: var(--text-2); padding: 12px 6px 6px; opacity: 0.6; }
        .asst-chat-item { display: flex; margin-bottom: 2.5px; align-items: center; gap: 8px; height: 35px; padding: 8px 10px; border-radius: 10px; cursor: pointer; transition: background 0.15s; position: relative; }
        .asst-chat-item:hover { background: var(--border-4); }
        .asst-chat-item.active { background: var(--border-3); }
        .asst-chat-item.active .asst-chat-title { color: var(--bright-text); }
        .asst-chat-icon { font-size: 13px; color: var(--text-2); flex-shrink: 0; width: 16px; text-align: center; }
        .asst-chat-title { font-size: 13px; color: var(--text); flex: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; line-height: 1.4; }
        .asst-chat-actions { display: none; gap: 2px; flex-shrink: 0; }
        .asst-chat-item:hover .asst-chat-actions { display: flex; }
        .asst-chat-action-btn { width: 22px; height: 22px; border-radius: 600px; border: none; background: transparent; color: var(--text-2); cursor: pointer; display: flex; align-items: center; justify-content: center; font-size: 11px; transition: all 0.15s; }
        .asst-chat-action-btn:hover { background: var(--border-2); color: var(--bright-text); }
        .asst-chat-action-btn.delete:hover { color: #ff4444; }
        @media (hover: none) {
          .asst-chat-actions { display: flex; }
          .asst-chat-action-btn { width: 28px; height: 28px; }
        }
        .asst-sidebar-bottom { padding: 12px; border-top: 1px solid var(--border-3); flex-shrink: 0; display: flex; flex-direction: column; gap: 10px; }
        .asst-usage-panel { background: var(--bg-2); border: 1px solid var(--border-3); border-radius: 12px; padding: 10px; }
        .asst-usage-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 8px; }
        .asst-usage-title { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--text); font-weight: 600; }
        .asst-tier { font-size: 10px; line-height: 1; color: var(--text-2); border: 1px solid var(--border-3); border-radius: 8px; padding: 4px 6px; text-transform: uppercase; letter-spacing: 0; }
        .asst-tier.plus { color: var(--bright-text); border-color: var(--accent); background: color-mix(in srgb, var(--accent) 18%, transparent); }
        .asst-usage-meter { height: 5px; border-radius: 100px; background: var(--border-4); overflow: hidden; }
        .asst-usage-meter span { display: block; height: 100%; border-radius: inherit; background: var(--accent); transition: width 0.25s ease; }
        .asst-usage-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 5px 8px; margin-top: 8px; font-size: 11px; color: var(--text-2); }
        .asst-usage-grid span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .asst-usage-reset { margin-top: 7px; font-size: 10px; color: var(--text-2); opacity: 0.75; }
        
        #asst-main { flex: 1; display: flex; flex-direction: column; height: 100%; overflow: hidden; position: relative; width: 100%; }
        .asst-header { display: flex; align-items: center; justify-content: space-between; padding: 0 20px; height: 56px; border-bottom: 1px solid var(--border-3); flex-shrink: 0; background: var(--bg); }
        .asst-header-left { display: flex; align-items: center; gap: 10px; }
        .asst-header-title { font-size: 14px; color: var(--text); font-weight: 500; max-width: 300px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .asst-header-btn { width: 32px; height: 32px; border-radius: 10px; border: none; background: transparent; color: var(--text-2); cursor: pointer; display: flex; align-items: center; justify-content: center; font-size: 16px; transition: all 0.15s; }
        .asst-header-btn:hover { background: var(--border-3); color: var(--bright-text); }
        .asst-messages-container { flex: 1; overflow-y: auto; overflow-x: hidden; padding: 24px 0 200px; scrollbar-width: thin; scrollbar-color: var(--border-2) transparent; }
        .asst-messages-container::-webkit-scrollbar { width: 6px; }
        .asst-messages-container::-webkit-scrollbar-thumb { background: var(--border-2); border-radius: 4px; }
        .asst-messages-inner { max-width: 680px; margin: 0 auto; padding: 0 20px; width: 100%; }
        .asst-start-screen { display: flex; flex-direction: column; align-items: center; justify-content: center; min-height: 60vh; gap: 32px; text-align: center; padding: 40px 20px; }
        .asst-start-title { font-size: 28px; font-weight: 600; color: var(--bright-text); letter-spacing: -0.5px; line-height: 1.2; }
        .asst-suggestions { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; width: 100%; max-width: 500px; }
        .asst-chip { background: var(--bg-3); border: 1px solid var(--border-3); border-radius: 10px; padding: 12px 14px; text-align: left; cursor: pointer; transition: all 0.2s; font-size: 13px; color: var(--text); font-family: inherit; line-height: 1.4; }
        .asst-chip:hover { background: var(--bg-4); border-color: var(--border-2); color: var(--bright-text); }
        .asst-chip-icon { font-size: 20px; margin-bottom: 6px; display: block; }
        .asst-chip-sub { font-size: 12px; color: var(--text-2); display: block; margin-top: 2px; }
        .message { display: flex; margin-bottom: 6px; }
        .user-message { justify-content: flex-end; }
        .ai-message { justify-content: flex-start; }
        .message-content { line-height: 1.6; font-size: 14.5px; overflow-wrap: break-word; word-break: break-word; }
        .user-content { background: var(--bg-3); border: 1px solid var(--border-3); border-radius: 15px; padding: 10px 14px; max-width: 75%; color: var(--bright-text); opacity: 0; transition: opacity 0.25s; }
        .user-content.show { opacity: 1; }
        .ai-content { background: transparent; max-width: 100%; width: 100%; padding: 4px 0; color: var(--text); }
        .user-image-preview { max-width: 260px; max-height: 200px; border-radius: 17px; border: 1px solid var(--border-2); display: block; margin-bottom: 6px; object-fit: cover; }
        .ai-content p { color: var(--text); margin: 0 0 12px; line-height: 1.7; }
        .ai-content p:last-child { margin-bottom: 0; }
        .ai-content h1 { font-size: 1.6em; font-weight: 700; color: var(--bright-text); border-bottom: 1px solid var(--border-3); padding-bottom: 8px; margin: 20px 0 12px; }
        .ai-content h2 { font-size: 1.3em; font-weight: 600; color: var(--bright-text); margin: 18px 0 10px; }
        .ai-content h3 { font-size: 1.1em; font-weight: 600; color: var(--text); margin: 14px 0 8px; }
        .ai-content ul, .ai-content ol { padding-left: 22px; margin: 10px 0; }
        .ai-content li { margin-bottom: 6px; line-height: 1.6; color: var(--text); }
        .ai-content blockquote { margin: 16px 0; padding: 12px 20px; background: var(--border-4); border-left: 3px solid var(--accent); border-radius: 15px; color: var(--text-2); font-style: italic; }
        .ai-content hr { border: none; height: 1px; background: var(--border-3); margin: 24px 0; }
        .ai-content code:not(pre code) { background: var(--bg-4); color: #e1d5a1; padding: 2px 6px; border-radius: 14px; font-family: "Roboto Mono", monospace; font-size: 0.88em; }
        .ai-content a { color: var(--accent); text-decoration: none; border-bottom: 1px solid transparent; transition: border-color 0.2s; }
        .ai-content a:hover { border-bottom-color: var(--accent); }
        .asst-table-scroll { overflow-x: auto; margin: 16px 0; }
        .asst-table-scroll > table { margin: 0; }
        .ai-content table { width: 100%; border-collapse: collapse; margin: 16px 0; font-size: 0.9em; border: 1px solid var(--border-3); border-radius: 15px; overflow: hidden; }
        .ai-content th { background: var(--bg-3); padding: 10px 14px; text-align: left; font-weight: 600; border-bottom: 1px solid var(--border-2); color: var(--bright-text); }
        .ai-content td { padding: 9px 14px; border-bottom: 1px solid var(--border-4); color: var(--text); }
        .ai-content img { max-width: 100%; border-radius: 15px; margin: 10px 0; border: 1px solid var(--border-3); }
        .code-block-container { background: var(--bg-2); border: 1px solid var(--border-3); border-radius: 15px; margin: 14px 0; overflow: clip; }
        .code-block-top-bar { display: flex; justify-content: space-between; align-items: center; background: var(--bg-3); padding: 8px 14px; border-bottom: 1px solid var(--border-4); }
        .code-block-language { color: var(--text-2); font-size: 11px; font-family: "Roboto Mono", monospace; text-transform: uppercase; letter-spacing: 0.5px; }
        .code-block-copy-button { background: transparent; border: none; color: var(--text-2); cursor: pointer; display: flex; align-items: center; gap: 6px; padding: 3px 8px; border-radius: 5px; font-size: 12px; transition: all 0.2s; font-family: inherit; }
        .code-block-copy-button:hover { background: var(--border-2); color: var(--bright-text); }
        .code-block-copy-button.copied { color: #34d399; }
        .code-block-pre { margin: 0 !important; padding: 14px !important; background: transparent !important; overflow-x: auto; }
        .code-block-pre code { font-family: "Roboto Mono", monospace !important; font-size: 13px; line-height: 1.55; background: transparent !important; white-space: pre; }
        .asst-typing { display: flex; align-items: center; gap: 10px; padding: 8px 0 16px; opacity: 0; transition: opacity 0.2s; }
        .asst-typing.show { opacity: 1; }
        .message-actions-row { display: flex; align-items: center; gap: 3px; padding: 4px 0 16px; opacity: 0; transition: opacity 0.3s; }
        .message-actions-row.show { opacity: 1; }
        .act-btn { width: 28px; height: 28px; border-radius: 8px; border: none; background: transparent; color: var(--text-2); cursor: pointer; display: flex; align-items: center; justify-content: center; font-size: 13px; transition: all 0.15s; }
        .act-btn:hover { background: var(--border-3); color: var(--text); }
        .asst-scroll-btn { position: absolute; bottom: 150px; left: 50%; transform: translateX(-50%); width: 36px; height: 36px; border-radius: 50%; background: var(--bg-3); border: 1px solid var(--border-2); color: var(--text); font-size: 16px; display: flex; align-items: center; justify-content: center; cursor: pointer; opacity: 0; pointer-events: none; transition: opacity 0.25s; z-index: 20; }
        .asst-scroll-btn.show { opacity: 1; pointer-events: auto; }
        .asst-scroll-btn:hover { background: var(--bg-4); }
        .asst-input-area { position: absolute; bottom: 0; left: 0; right: 0; padding: 0 20px 20px; background: linear-gradient(to top, var(--bg) 70%, transparent); z-index: 10; }
        .asst-input-inner { max-width: 680px; margin: 0 auto; }
        .asst-img-strip { display: flex; gap: 8px; margin-bottom: 8px; flex-wrap: wrap; }
        .asst-img-wrap { position: relative; width: 60px; height: 60px; border-radius: 17px; overflow: visible; flex-shrink: 0; }
        .asst-img-thumb { width: 60px; height: 60px; border-radius: 17px; object-fit: cover; border: 1px solid var(--border-2); display: block; }
        .asst-img-remove { position: absolute; top: -6px; right: -6px; width: 18px; height: 18px; border-radius: 50%; background: #ff4444; border: none; color: #fff; font-size: 10px; cursor: pointer; display: flex; align-items: center; justify-content: center; z-index: 2; }
        .asst-input-box { display: flex; align-items: flex-end; gap: 8px; background: var(--bg-2); border: 1px solid var(--border-2); border-radius: 15px; padding: 10px 10px 10px 14px; transition: border-color 0.2s; }
        .asst-input-box:focus-within { border-color: var(--border); }
        .asst-textarea { flex: 1; background: transparent; border: none; outline: none; color: var(--bright-text); font-size: 14px; font-family: inherit; resize: none; align-self: center; max-height: 160px; line-height: 1.5; scrollbar-width: none; padding: 2px 0; overflow-y: auto; }
        .asst-textarea::placeholder { color: var(--border); }
        .asst-textarea::-webkit-scrollbar { display: none; }
        .asst-input-actions { display: flex; align-items: center; gap: 4px; flex-shrink: 0; padding-bottom: 2px; }
        .asst-input-btn { width: 34px; height: 34px; border-radius: 12px; border: none; background: transparent; color: var(--text-2); cursor: pointer; display: flex; align-items: center; justify-content: center; font-size: 16px; transition: all 0.15s; }
        .asst-input-btn:hover { background: var(--border-3); color: var(--text); }
        .asst-send-btn { width: 34px; height: 34px; border-radius: 12px; border: none; background: var(--accent); color: #fff; cursor: pointer; display: flex; align-items: center; justify-content: center; font-size: 14px; transition: all 0.2s; flex-shrink: 0; }
        .asst-send-btn:hover { background: var(--accent-2, var(--accent)); }
        .asst-send-btn.disabled { background: var(--border-3); color: var(--text-2); cursor: not-allowed; pointer-events: none; }
        .asst-send-btn.stop { background: var(--bg-3); border: 1px solid var(--border-2); color: var(--text); }
        .asst-send-btn.stop:hover { background: var(--bg-4); }
        .asst-input-footer { text-align: center; font-size: 11px; color: var(--text-2); margin-top: 8px; opacity: 0.5; }
        .asst-limit-banner { text-align: center; font-size: 13px; font-weight: 600; color: var(--bright-text); background: var(--bg-2); border: 1px solid var(--border-2); border-radius: 12px; padding: 10px 14px; margin-bottom: 10px; }
        .asst-textarea:disabled { opacity: 0.5; cursor: not-allowed; }
        .asst-input-btn:disabled, .asst-chip:disabled { opacity: 0.5; pointer-events: none; }
        .asst-no-chats { padding: 24px 12px; text-align: center; color: var(--text-2); font-size: 13px; line-height: 1.6; }
        .asst-no-chats svg { margin: 0 auto 8px; display: block; opacity: 0.4; }
        
        .ai-content ul {
          list-style-type: disc;
          padding-left: 22px;
          margin: 10px 0;
        }
        .ai-content ol {
          list-style-type: decimal;
          padding-left: 22px;
          margin: 10px 0;
        }
        .ai-content li {
          margin-bottom: 6px;
          line-height: 1.6;
          color: var(--text);
        }
        
        /* 767/768 rather than 768/769 so these agree with Tailwind's md, which
           the drawer backdrop (md:hidden) uses; at exactly 768 the drawer used
           to open with no backdrop to dismiss it. */
        @media (max-width: 767px) {
          .desktop-sidebar {
            display: none !important;
          }
          #asst-sidebar {
            position: fixed;
            left: 0;
            top: 0;
            height: 100%;
            z-index: 50;
            box-shadow: none;
          }
          .asst-header-title {
            max-width: 200px;
          }
        }
        
        @media (min-width: 768px) {
          .mobile-sidebar,
          .asst-sidebar-toggle {
            display: none !important;
          }
          #asst-sidebar {
            position: relative;
            transform: none !important;
          }
        }
      `}{__FERN__ && FERN_CSS}</style>

      <div
        className={
          __FERN__ && !railOpen
            ? "assistant-root asst-rail-collapsed"
            : "assistant-root"
        }
      >
        <div id="asst-sidebar" className="desktop-sidebar">
          {sidebarContent}
        </div>
        <AnimatePresence>
          {sidebarOpen && (
            <>
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                className="fixed inset-0 bg-black/60 z-40 md:hidden"
                onClick={() => setSidebarOpen(false)}
              />
              <motion.div
                id="asst-sidebar"
                className="mobile-sidebar"
                initial={{ x: "-100%" }}
                animate={{ x: 0 }}
                exit={{ x: "-100%" }}
                transition={{ type: "spring", stiffness: 400, damping: 35 }}
              >
                {sidebarContent}
              </motion.div>
            </>
          )}
        </AnimatePresence>

        <main id="asst-main">
          <header className="asst-header">
            <div className="asst-header-left">
              <motion.button
                whileHover={{ scale: 1.05 }}
                whileTap={{ scale: 0.95 }}
                className="asst-header-btn asst-sidebar-toggle"
                aria-label="Open sidebar"
                title="Open sidebar"
                onClick={() => setSidebarOpen(true)}
              >
                <PanelLeft size={16} />
              </motion.button>
              <motion.span
                key={activeChat?.title}
                initial={{ opacity: 0, y: -10 }}
                animate={{ opacity: 1, y: 0 }}
                className="asst-header-title"
              >
                {activeChat?.title || "New Chat"}
              </motion.span>
            </div>
            <div style={{ display: "flex", gap: 4 }}>
              <motion.button
                whileHover={{ scale: 1.05 }}
                whileTap={{ scale: 0.95 }}
                className="asst-header-btn"
                aria-label="Clear chat"
                title="Clear chat"
                onClick={async () => {
                  if (!activeChat) return;
                  if (
                    activeChat.messages.length > 0 &&
                    !(await confirmDialog({
                      title: "Clear chat?",
                      message: "Every message in this chat will be gone for good.",
                      confirmText: "Clear",
                      danger: true,
                    }))
                  )
                    return;
                  setChats((prev) => {
                    const next = prev.map((c) =>
                      c.id === activeChat.id
                        ? { ...c, messages: [], title: "New Chat" }
                        : c,
                    );
                    saveChats(next);
                    return next;
                  });
                  setMessages([]);
                  setStreamingContent(null);
                }}
              >
                <Trash2 size={16} />
              </motion.button>
            </div>
          </header>

          <div
            className="asst-messages-container"
            ref={messagesContainerRef}
            onScroll={handleScroll}
          >
            <div className="asst-messages-inner" onClick={handleCodeCopy}>
              {messages.length === 0 && !showTyping && !streamingContent ? (
                <motion.div
                  initial={{ opacity: 0, y: 20 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ type: "spring", stiffness: 300 }}
                  className="asst-start-screen"
                >
                  <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    transition={{ delay: 0.05 }}
                    className="asst-start-title"
                  >
                    What can I help
                    <br />
                    you with today?
                  </motion.div>
                  <div className="asst-suggestions">
                    {SUGGESTIONS.map((s, idx) => (
                      <motion.button
                        key={s.prompt}
                        initial={{ opacity: 0, y: 8 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ delay: 0.05 + idx * 0.03 }}
                        className="asst-chip"
                        disabled={limitReached}
                        onClick={() => {
                          setInputText(s.prompt);
                          setTimeout(() => sendMessage(), 0);
                        }}
                      >
                        <span className="asst-chip-icon">{s.icon}</span>
                        {s.title}
                        <span className="asst-chip-sub">{s.sub}</span>
                      </motion.button>
                    ))}
                  </div>
                </motion.div>
              ) : (
                <>
                  {messages.map((msg, i) => renderMessage(msg, i))}
                  {__FERN_BRAND__ && Lattice ? (
                    // Under the conversation: the wave while the answer is
                    // on its way, then the cross if it failed.
                    think && (
                      <div className="py-2 pb-4">
                        <Suspense fallback={null}>
                          <Lattice status={think} />
                        </Suspense>
                      </div>
                    )
                  ) : (
                    <AnimatePresence>
                      {showTyping && (
                        <motion.div
                          initial={{ opacity: 0, y: 10 }}
                          animate={{ opacity: 1, y: 0 }}
                          exit={{ opacity: 0, y: -10 }}
                          className="asst-typing show"
                        >
                          <ThoughtLine />
                        </motion.div>
                      )}
                    </AnimatePresence>
                  )}
                  {streamingContent &&
                    streamingContent.startsWith("__error__:") && (
                      <motion.div
                        initial={{ opacity: 0, x: -20 }}
                        animate={{ opacity: 1, x: 0 }}
                        className="message ai-message"
                      >
                        <div className="message-content ai-content">
                          <span style={{ color: "#ff4444" }}>
                            Error:{" "}
                            {escHtml(
                              streamingContent.replace("__error__:", ""),
                            )}
                          </span>
                        </div>
                      </motion.div>
                    )}
                  {streamingContent === "__stopped__" && (
                    <motion.div
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      className="message ai-message"
                    >
                      <div className="message-content ai-content">
                        <span style={{ color: "var(--text-2)", fontSize: 13 }}>
                          Generation stopped.
                        </span>
                      </div>
                    </motion.div>
                  )}
                </>
              )}
              <div ref={messagesEndRef} />
            </div>
          </div>

          <AnimatePresence>
            {showScrollBtn && (
              <motion.button
                initial={{ opacity: 0, scale: 0.8, y: 20 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.8, y: 20 }}
                whileHover={{ scale: 1.1 }}
                whileTap={{ scale: 0.9 }}
                className="asst-scroll-btn show"
                onClick={() => scrollToBottom()}
              >
                <ArrowDown size={16} />
              </motion.button>
            )}
          </AnimatePresence>

          <div className="asst-input-area">
            <div className="asst-input-inner">
              {limitReached && (
                <div className="asst-limit-banner" role="status">
                  {limitMessage}
                  {usage ? ` · resets ${formatResetTime(usage.resetAt)}` : ""}
                </div>
              )}
              <AnimatePresence>
                {pendingImages.length > 0 && (
                  <motion.div
                    initial={{ opacity: 0, y: 20 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: 20 }}
                    className="asst-img-strip"
                  >
                    {pendingImages.map((src, i) => (
                      <motion.div
                        key={i}
                        initial={{ opacity: 0, scale: 0.8 }}
                        animate={{ opacity: 1, scale: 1 }}
                        exit={{ opacity: 0, scale: 0.8 }}
                        whileHover={{ scale: 1.05 }}
                        className="asst-img-wrap"
                      >
                        <img src={src} className="asst-img-thumb" alt="" />
                        <motion.button
                          whileHover={{ scale: 1.1 }}
                          whileTap={{ scale: 0.9 }}
                          className="asst-img-remove"
                          onClick={() =>
                            setPendingImages((prev) =>
                              prev.filter((_, j) => j !== i),
                            )
                          }
                        >
                          <Plus
                            size={10}
                            style={{ transform: "rotate(45deg)" }}
                          />
                        </motion.button>
                      </motion.div>
                    ))}
                  </motion.div>
                )}
              </AnimatePresence>
              <motion.div
                className="asst-input-box"
                whileFocus={{ borderColor: "var(--border)" }}
              >
                <textarea
                  ref={textareaRef}
                  className="asst-textarea"
                  disabled={limitReached}
                  placeholder={limitReached ? limitMessage : placeholder}
                  rows={1}
                  value={inputText}
                  onChange={(e) => {
                    setInputText(e.target.value);
                    handleInput();
                  }}
                  onKeyDown={handleKeyDown}
                  onPaste={handlePaste}
                />
                <div className="asst-input-actions">
                  {isUnlimited && (
                    <ModelSelect value={chatModel(activeChat?.model, true)} onChange={setChatModel} />
                  )}
                  <motion.button
                    whileHover={{ scale: 1.05}}
                    whileTap={{ scale: 0.95 }}
                    className="asst-input-btn"
                    title="Attach image"
                    disabled={limitReached}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <Image size={16} />
                  </motion.button>
                  <motion.button
                    whileHover={{
                      scale: hasContent && !isGenerating ? 1.05 : 1,
                    }}
                    whileTap={{ scale: hasContent && !isGenerating ? 0.95 : 1 }}
                    animate={{
                      scale: isGenerating ? [1, 1.1, 1] : 1,
                    }}
                    transition={{
                      duration: 0.5,
                      repeat: isGenerating ? Infinity : 0,
                    }}
                    className={`asst-send-btn${isGenerating ? " stop" : !hasContent || limitReached ? " disabled" : ""}`}
                    aria-label={isGenerating ? "Stop generating" : "Send message"}
                    title={isGenerating ? "Stop generating" : limitReached ? limitMessage : "Send message"}
                    disabled={limitReached && !isGenerating}
                    onClick={() => void sendMessage()}
                  >
                    {isGenerating ? (
                      <Square size={14} />
                    ) : (
                      <ArrowUp size={14} />
                    )}
                  </motion.button>
                </div>
              </motion.div>
              <div className="asst-input-footer">
                {limitReached
                  ? `${limitMessage} · resets ${usage ? formatResetTime(usage.resetAt) : "tomorrow"}`
                  : usage
                    ? isUnlimited
                      ? `${usedToday} today · unlimited`
                      : `${usedToday}/${dailyLimit} today · ${remainingToday} remaining · resets ${formatResetTime(usage.resetAt)}`
                    : `${NAME} AI can make mistakes. Please verify important info.`}
              </div>
            </div>
          </div>
        </main>

        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          multiple
          style={{ display: "none" }}
          onChange={handleFileChange}
        />
      </div>
    </>
  );
}
