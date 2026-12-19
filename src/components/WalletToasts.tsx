import { AnimatePresence, motion } from "motion/react";
import { Coins, Trophy, CircleAlert } from "lucide-react";
import { useWalletToasts } from "../lib/wallet";

// Global credit notifications. Mounted once at the app root so earnings show
// up no matter which page (or shell tab) the user is on.
export default function WalletToasts() {
  const toasts = useWalletToasts();

  return (
    // max-sm:bottom-16 clears the shell's bottom bar on a phone.
    <div className="fixed bottom-4 right-4 z-[100] flex flex-col items-end gap-2 pointer-events-none max-sm:bottom-16 max-w-[calc(100vw-2rem)]">
      <AnimatePresence initial={false}>
        {toasts.map((t) => {
          const Icon =
            t.tone === "capped"
              ? CircleAlert
              : t.title.startsWith("Achievement")
                ? Trophy
                : Coins;
          return (
            <motion.div
              key={t.id}
              layout
              initial={{ opacity: 0, x: 24, scale: 0.95 }}
              animate={{ opacity: 1, x: 0, scale: 1 }}
              exit={{ opacity: 0, x: 16, scale: 0.95 }}
              transition={{ duration: 0.18 }}
              className="flex items-center gap-2.5 rounded-xl border border-(--border-3) bg-(--bg-1) px-3.5 py-2.5 shadow-xl shadow-black/30 max-w-full"
            >
              <Icon
                size={16}
                className={
                  t.tone === "capped" ? "text-(--text-muted)" : "text-(--accent)"
                }
              />
              <div className="min-w-0">
                <p className="text-xs font-semibold text-(--bright-text) whitespace-nowrap max-sm:whitespace-normal">
                  {t.title}
                </p>
                {t.detail && (
                  <p className="text-[11px] text-(--text-muted) whitespace-nowrap max-sm:whitespace-normal">
                    {t.detail}
                  </p>
                )}
              </div>
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
}
