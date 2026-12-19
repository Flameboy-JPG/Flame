import { Eye, X } from "lucide-react";
import { viewAs } from "../lib/viewAs";

// On screen the whole time in a view-as window, so it is never taken for the
// owner's own.
export default function ViewAsBar() {
  if (!viewAs) return null;
  const until = new Date(viewAs.expiresAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return (
    <div className="pointer-events-none fixed inset-x-0 top-0 z-[200] flex justify-center px-4">
      <div className="pointer-events-auto flex min-w-0 items-center gap-1.5 rounded-b-xl border border-t-0 border-amber-500/40 bg-(--bg-1) py-0.5 pl-2.5 pr-0.5 text-[11px] text-(--bright-text) shadow-2xl">
        <Eye size={12} className="shrink-0 text-amber-400" />
        <span className="truncate">
          Signed in as @{viewAs.username} · until {until}
        </span>
        <button
          onClick={() => window.close()}
          aria-label="Close this window"
          title="Close this window"
          className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-(--text-muted) hover:bg-(--bg-3) hover:text-(--bright-text) transition-colors"
        >
          <X size={12} />
        </button>
      </div>
    </div>
  );
}
