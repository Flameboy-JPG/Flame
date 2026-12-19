import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { bootControllerWithRetry } from "../lib/proxy/boot";
import { HistoryUrlPlugin, PopupPlugin } from "../lib/riptide";
import { popupEvents } from "../lib/popupEvents";
import { clearLaunch, readLaunch } from "../lib/assetUrl";
import { readSettings } from "../lib/settings";
import { openStompTab, stompChosen } from "../lib/stompTab";

// Where a popped-out page's address is kept once it is off the address bar,
// so the window can still be reloaded. Per window, and gone when it closes.
const KEPT = "cherri_embed";

export default function Embed() {
  const [searchParams, setSearchParams] = useSearchParams();
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [error, setError] = useState<string | null>(null);
  // Read once: the address is cleared of it below, and that must not look
  // like a page that was given nothing to show.
  const [target] = useState(() => {
    const given = readLaunch(searchParams);
    try {
      if (given) sessionStorage.setItem(KEPT, given);
      return given ?? sessionStorage.getItem(KEPT);
    } catch {
      return given;
    }
  });

  // A window of its own would otherwise spell out the page it proxies for as
  // long as it is open. In a frame nobody sees the address, and whatever put
  // the frame there may still read it.
  useEffect(() => {
    if (window.top !== window || readLaunch(searchParams) === null) return;
    setSearchParams(clearLaunch, { replace: true });
  }, [searchParams, setSearchParams]);

  useEffect(() => {
    if (!target) {
      setError("No URL was provided to embed.");
      return;
    }

    let cancelled = false;
    setError(null);

    const runDefault = async () => {
      try {
        const scramjet = await bootControllerWithRetry();

        if (cancelled) return;

        const frame = frameRef.current;
        if (!frame) return;

        // Standalone /embed has no tab shell, so a popup may go unhandled.
        // Catching it is still right: nothing escapes the proxy either way.
        const sjFrame = scramjet.createFrame(frame, {
          plugins: [
            new HistoryUrlPlugin(),
            new PopupPlugin((url) => popupEvents.emit(url)),
          ],
        });
        sjFrame.go(target);
      } catch (e) {
        if (!cancelled)
          setError(e instanceof Error ? e.message : "Failed to start proxy.");
      }
    };

    // A window opened for the second engine runs on it, and falls back to the
    // first the way a tab does when it cannot start.
    const frameOnStomp = frameRef.current;
    if (stompChosen(readSettings().engine) && frameOnStomp) {
      const tab = openStompTab(frameOnStomp, { start: () => {}, navigate: () => {} }, () => {
        if (!cancelled) void runDefault();
      });
      tab.go(target);
      return () => {
        cancelled = true;
        tab.dispose();
      };
    }

    void runDefault();

    return () => {
      cancelled = true;
    };
  }, [target]);

  return (
    <div className="w-full h-full bg-black relative">
      {error && (
        <div className="absolute inset-0 flex items-center justify-center text-(--text-muted) text-sm p-4 text-center">
          {error}
        </div>
      )}
      <iframe
        ref={frameRef}
        className="w-full h-full bg-black border-0"
        allowFullScreen
        allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
      />
    </div>
  );
}
