import { useEffect, useRef, useState } from "react";
import { AnimatePresence } from "motion/react";
import { ImagePlus, Reply, Send, Smile, X } from "lucide-react";
import { ERROR_BANNER } from "../../lib/ui";
import {
  activeTypers,
  addPending,
  applySent,
  dmApi,
  dmErrorText,
  dropPending,
  useDms,
  type DmMessage,
} from "../../lib/dms";
import DmGifPicker from "./DmGifPicker";
import type { DmEmojiKit } from "./emojiKit";

const TYPING_EVERY_MS = 3000;

function EmojiSlot({ kit, onPick, onClose }: { kit: DmEmojiKit; onPick: (e: string) => void; onClose: () => void }) {
  return <>{kit.renderComposerPicker(onPick, onClose)}</>;
}

function SuggestSlot(p: {
  kit: DmEmojiKit;
  query: string;
  matches: [string, string][];
  sel: number;
  onHover: (i: number) => void;
  onPick: (t: string) => void;
}) {
  return <>{p.kit.renderSuggest(p.query, p.matches, p.sel, p.onHover, p.onPick)}</>;
}

/** The message box of one conversation (keyed by id, so each keeps its draft).
 * Refused sends come back as a banner under the box. */
export default function DmComposer({
  conversationId,
  placeholder,
  canAttach,
  replyingTo,
  onClearReply,
  disabled,
  emoji,
}: {
  conversationId: string;
  placeholder: string;
  canAttach: boolean;
  replyingTo: DmMessage | null;
  onClearReply: () => void;
  disabled?: boolean;
  emoji: DmEmojiKit;
}) {
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const lastTyping = useRef(0);
  const fileInput = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const [token, setToken] = useState<{ start: number; query: string } | null>(null);
  const [matches, setMatches] = useState<[string, string][]>([]);
  const [sel, setSel] = useState(0);
  const [panel, setPanel] = useState<"emoji" | "gif" | null>(null);
  const { typing } = useDms();

  // Expire a typer whose frame is old: a re-render per second only while one shows.
  const [now, setNow] = useState(() => Date.now());
  const typers = activeTypers(typing[conversationId], now);
  const anyTyper = (typing[conversationId]?.length ?? 0) > 0;
  useEffect(() => {
    if (!anyTyper) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [anyTyper]);

  const send = async () => {
    const body = text.trim();
    if ((!body && !file) || busy || disabled) return;
    setError("");
    // Text goes up at once as a greyed pending row and the box clears, so the
    // screening call (a second or two) is not spent staring at the composer.
    // The server still refuses before anyone else sees it; a refusal puts the
    // text back.
    if (!file) {
      const replyId = replyingTo?.id ?? null;
      const key = addPending(conversationId, body, replyId);
      setText("");
      closeSuggest();
      onClearReply();
      try {
        const { message } = await dmApi.send(conversationId, body, replyId ?? undefined);
        applySent(conversationId, message);
      } catch (err) {
        setText((t) => (t.trim() ? t : body));
        setError(dmErrorText(err));
      } finally {
        dropPending(conversationId, key);
      }
      return;
    }
    setBusy(true);
    try {
      const { message } = file
        ? await dmApi.upload(conversationId, file, body || undefined)
        : await dmApi.send(conversationId, body, replyingTo?.id);
      applySent(conversationId, message);
      setText("");
      closeSuggest();
      setFile(null);
      onClearReply();
    } catch (err) {
      setError(dmErrorText(err));
    } finally {
      setBusy(false);
    }
  };

  const closeSuggest = () => {
    setToken(null);
    setMatches([]);
  };
  const detect = (value: string, caret: number) => {
    const m = value.slice(0, caret).match(/(^|\s):([a-zA-Z0-9_+-]{1,30})$/);
    const found = m ? emoji.suggest(m[2]) : [];
    if (!m || found.length === 0) {
      if (token) closeSuggest();
      return;
    }
    setToken({ start: caret - m[2].length - 1, query: m[2] });
    setMatches(found);
    setSel(0);
  };
  const applySuggest = (ch: string) => {
    if (!token) return;
    const end = token.start + 1 + token.query.length;
    const caret = token.start + ch.length + 1;
    setText((t) => t.slice(0, token.start) + ch + " " + t.slice(end));
    closeSuggest();
    requestAnimationFrame(() => {
      box.current?.focus();
      box.current?.setSelectionRange(caret, caret);
    });
  };

  const insertEmoji = (e: string) => {
    const el = box.current;
    const at = el?.selectionStart ?? text.length;
    const end = el?.selectionEnd ?? at;
    setText((t) => t.slice(0, at) + e + t.slice(end));
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(at + e.length, at + e.length);
    });
  };

  const sendGif = async (gifId: string) => {
    if (busy || disabled) return;
    setPanel(null);
    setBusy(true);
    setError("");
    try {
      const { message } = await dmApi.sendGif(conversationId, gifId, text.trim() || undefined, replyingTo?.id);
      applySent(conversationId, message);
      setText("");
      onClearReply();
    } catch (err) {
      setError(dmErrorText(err));
    } finally {
      setBusy(false);
    }
  };

  const typingLine =
    typers.length === 0
      ? ""
      : typers.length === 1
        ? `${typers[0].username} is typing…`
        : typers.length === 2
          ? `${typers[0].username} and ${typers[1].username} are typing…`
          : "Several people are typing…";

  return (
    <div className="relative shrink-0 px-2 pb-2 sm:px-4 sm:pb-4">
      <div className="h-5 px-1 text-[11px] text-(--text-muted)">{typingLine}</div>
      {replyingTo && (
        <div className="mb-1 flex items-center gap-2 rounded-t-xl bg-(--bg-2) px-3 py-1.5 text-xs text-(--text-muted)">
          <Reply size={12} className="shrink-0" />
          <span className="min-w-0 flex-1 truncate">
            Replying to <span className="font-medium text-(--text)">{replyingTo.username}</span>
          </span>
          <button onClick={onClearReply} aria-label="Cancel reply" title="Cancel reply" className="hover:text-(--bright-text)">
            <X size={14} />
          </button>
        </div>
      )}
      {file && (
        <div className="mb-1 flex items-center gap-2 rounded-xl bg-(--bg-2) px-3 py-1.5 text-xs text-(--text)">
          <ImagePlus size={14} className="shrink-0 text-(--text-muted)" />
          <span className="min-w-0 flex-1 truncate">{file.name}</span>
          <button onClick={() => setFile(null)} aria-label="Remove attachment" title="Remove attachment" className="text-(--text-muted) hover:text-(--bright-text)">
            <X size={14} />
          </button>
        </div>
      )}
      {panel && <div className="fixed inset-0 z-20" onClick={() => setPanel(null)} />}
      <div className="relative z-30 flex items-end gap-2">
        {/* Inside the z-30 row so they sit above the z-20 click-catcher: outside
            it, a click on an emoji landed on the catcher and only closed the panel. */}
        <AnimatePresence>
          {panel === "emoji" && <EmojiSlot kit={emoji} onPick={insertEmoji} onClose={() => setPanel(null)} />}
          {panel === "gif" && canAttach && <DmGifPicker onPick={(id) => void sendGif(id)} />}
        </AnimatePresence>
        {token && matches.length > 0 && (
          <SuggestSlot kit={emoji} query={token.query} matches={matches} sel={sel} onHover={setSel} onPick={applySuggest} />
        )}
        {canAttach && (
          <>
            <input
              ref={fileInput}
              type="file"
              accept="image/*"
              hidden
              onChange={(e) => {
                setFile(e.target.files?.[0] ?? null);
                e.target.value = "";
              }}
            />
            <button
              onClick={() => fileInput.current?.click()}
              disabled={disabled}
              aria-label="Attach an image"
              title="Attach an image"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-(--bg-2) text-(--text-muted) transition-colors hover:text-(--bright-text) disabled:opacity-50 disabled:pointer-events-none"
            >
              <ImagePlus size={18} />
            </button>
          </>
        )}
        {canAttach && (
          <button
            onClick={() => setPanel((p) => (p === "gif" ? null : "gif"))}
            disabled={disabled}
            aria-label="GIF"
            title="GIF"
            className={`flex h-10 shrink-0 items-center justify-center rounded-xl bg-(--bg-2) px-2.5 text-xs font-bold tracking-wide transition-colors hover:text-(--bright-text) disabled:opacity-50 disabled:pointer-events-none ${panel === "gif" ? "text-(--accent)" : "text-(--text-muted)"}`}
          >
            GIF
          </button>
        )}
        <textarea
          ref={box}
          value={text}
          rows={1}
          disabled={disabled}
          placeholder={placeholder}
          onChange={(e) => {
            setText(e.target.value);
            detect(e.target.value, e.target.selectionStart);
            const t = Date.now();
            if (e.target.value && t - lastTyping.current > TYPING_EVERY_MS) {
              lastTyping.current = t;
              dmApi.typing(conversationId).catch(() => {});
            }
          }}
          onKeyDown={(e) => {
            if (token && matches.length > 0) {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                setSel((i) => (i + (e.key === "ArrowDown" ? 1 : matches.length - 1)) % matches.length);
                return;
              }
              if (e.key === "Enter" || e.key === "Tab") {
                e.preventDefault();
                applySuggest(matches[sel][1]);
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                closeSuggest();
                return;
              }
            }
            // Not on touch: a phone keyboard has no Shift+Enter, so Enter
            // stays the newline there and the send button submits.
            if (e.key === "Enter" && !e.shiftKey && !window.matchMedia("(hover: none)").matches) {
              e.preventDefault();
              void send();
            }
          }}
          className="max-h-32 min-h-[40px] min-w-0 flex-1 resize-none [field-sizing:content] rounded-xl bg-(--bg-2) px-3 py-2.5 text-sm text-(--bright-text) outline-none placeholder:text-(--text-muted) disabled:opacity-50 touch:py-2"
        />
        <button
          onClick={() => setPanel((p) => (p === "emoji" ? null : "emoji"))}
          disabled={disabled}
          aria-label="Emoji"
          title="Emoji"
          className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-(--bg-2) transition-colors hover:text-(--bright-text) disabled:opacity-50 disabled:pointer-events-none ${panel === "emoji" ? "text-(--accent)" : "text-(--text-muted)"}`}
        >
          <Smile size={18} />
        </button>
        <button
          onClick={() => void send()}
          disabled={disabled || busy || (!text.trim() && !file)}
          aria-label="Send"
          title="Send"
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-(--accent) text-black disabled:opacity-50 disabled:pointer-events-none"
        >
          <Send size={16} />
        </button>
      </div>
      {error && <div className={`${ERROR_BANNER} mt-2`}>{error}</div>}
    </div>
  );
}
