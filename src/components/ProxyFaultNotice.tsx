import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Check, Copy, TriangleAlert, X } from "lucide-react";
import { BTN_ICON, BTN_SECONDARY, btnDense } from "../lib/ui";
import { copyText } from "../lib/clipboard";
import type { FaultNotice } from "../lib/proxy/faultLog";
import type { FaultDef } from "../lib/proxy/faultCodes";

// Told by the proxy's boot (src/lib/proxy/faultLog.ts) over a window event
// rather than a store both import: the store would be a chunk of its own beside
// this entry code. The texts come with the first failure, not with the page.
const EVENT = "cherri:proxy-fault";

// Mounted once at the app root, like WispVerifyNotice, whose surface this copies.
export default function ProxyFaultNotice() {
  const [notice, setNotice] = useState<FaultNotice | null>(null);
  const [def, setDef] = useState<FaultDef | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const on = (e: Event) => {
      setCopied(false);
      setNotice((e as CustomEvent<FaultNotice | null>).detail ?? null);
    };
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, []);

  const code = notice?.code;
  useEffect(() => {
    if (!code) return;
    let live = true;
    void import("../lib/proxy/faultCodes").then((m) => {
      if (live) setDef(m.FAULTS[code]);
    });
    return () => {
      live = false;
    };
  }, [code]);

  const copy = async () => {
    if (!notice) return;
    if (await copyText(notice.report)) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    }
  };

  return (
    // max-sm:bottom-16 clears the shell's bottom bar on a phone.
    <div className="fixed bottom-4 left-1/2 z-[100] -translate-x-1/2 pointer-events-none max-sm:bottom-16 w-[26rem] max-w-[calc(100vw-2rem)]">
      <AnimatePresence>
        {notice && def && (
          <motion.div
            role="alert"
            initial={{ opacity: 0, y: 8, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.95 }}
            transition={{ duration: 0.18 }}
            className="pointer-events-auto flex items-start gap-2.5 rounded-xl border border-(--border-4) bg-(--bg-1) px-3.5 py-3 shadow-xl shadow-black/30"
          >
            <TriangleAlert size={16} className="mt-0.5 shrink-0 text-amber-400" />
            <div className="min-w-0 flex-1">
              <p className="text-xs font-semibold text-(--bright-text)">{def.title}</p>
              <p className="mt-0.5 text-[11px] leading-relaxed text-(--text-muted)">{def.hint}</p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <span className="rounded bg-(--bg-3) px-1.5 py-0.5 font-mono text-[10px] text-(--text)">{notice.tag}</span>
                {notice.retrying && <span className="text-[10px] text-(--text-muted)">Trying again…</span>}
                <button type="button" onClick={copy} className={`${btnDense(BTN_SECONDARY)} ml-auto flex items-center gap-1.5`}>
                  {copied ? <Check size={12} /> : <Copy size={12} />}
                  {copied ? "Copied" : "Copy diagnostic"}
                </button>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setNotice(null)}
              aria-label="Dismiss"
              title="Dismiss"
              className={BTN_ICON}
            >
              <X size={16} />
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
