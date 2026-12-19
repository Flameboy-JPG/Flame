import { useSyncExternalStore } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Loader2 } from "lucide-react";
import { isWispVerifying, subscribeWispVerifying } from "../lib/wispAuth";

// The check behind a wisp ticket runs out of sight (see lib/wispAuth.ts), so a
// proxied page waiting on it only looked slow to load. Mounted once at the app
// root, like WalletToasts, whose surface this copies.
export default function WispVerifyNotice() {
  const verifying = useSyncExternalStore(subscribeWispVerifying, isWispVerifying);

  return (
    // max-sm:bottom-16 clears the shell's bottom bar on a phone.
    <div className="fixed bottom-4 left-1/2 z-[100] -translate-x-1/2 pointer-events-none max-sm:bottom-16 max-w-[calc(100vw-2rem)]">
      <AnimatePresence>
        {verifying && (
          <motion.div
            role="status"
            initial={{ opacity: 0, y: 8, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.95 }}
            transition={{ duration: 0.18 }}
            className="flex items-center gap-2.5 rounded-xl border border-(--border-3) bg-(--bg-1) px-3.5 py-2.5 shadow-xl shadow-black/30"
          >
            <Loader2 size={14} className="shrink-0 animate-spin text-(--accent)" />
            <p className="text-xs font-semibold text-(--bright-text) whitespace-nowrap">Loading verification…</p>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
