import { useSearchParams, useNavigate } from "react-router-dom";
import { useEffect, useRef, useState, useCallback } from "react";
import { motion, AnimatePresence } from "motion/react";
import { ArrowLeft, RotateCw, Maximize2, Star } from "lucide-react";
import { pullCloudSave, pushCloudSave } from "../lib/cloudSave";
import { appUrl, launchQuery, mediaUrl } from "../lib/assetUrl";
import { apiOrigin } from "../lib/api-origin";
import { getFavs, saveFavs } from "../lib/favorites";
import { navigateShell } from "../lib/shellNavigate";
import { SCHEME } from "../lib/internalPages";
import { BTN_ICON } from "../lib/ui";

export default function Launcher() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const raw = searchParams.get("g") ?? "";
  const launchId = raw;
  const game = raw;
  const name = searchParams.get("name") ?? "Game";
  const img = searchParams.get("img") ?? "";

  const frameRef = useRef<HTMLIFrameElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const hideTimer = useRef<number | null>(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [chromeVisible, setChromeVisible] = useState(true);
  const [favs, setFavs] = useState<string[]>(getFavs);

  const isFav = launchId ? favs.includes(launchId) : false;

  useEffect(() => {
    pullCloudSave().then(() => setFavs(getFavs()));
  }, []);

  const showChrome = useCallback(() => {
    setChromeVisible(true);
    if (hideTimer.current) window.clearTimeout(hideTimer.current);
    // Touches inside the iframe never bubble to the wake handlers on the
    // container, so on a touch device a hidden toolbar would stay hidden.
    if (window.matchMedia("(hover: none)").matches) return;
    hideTimer.current = window.setTimeout(() => setChromeVisible(false), 2400);
  }, []);

  useEffect(() => {
    if (!game) {
      setError("No game specified.");
      setLoading(false);
      return;
    }

    if (
      game.startsWith("/") ||
      game.startsWith("./") ||
      game.startsWith("http://") ||
      game.startsWith("https://")
    ) {
      // Our own hosting (/fruit/* and the legacy catalogs under /stores/*) loads directly.
      // On a CDN build mediaUrl() has already made those absolute URLs on the
      // API host, so "ours" means same-origin OR the API origin — otherwise
      // every local game would be mistaken for a third-party site.
      // Anything else — CKV points at wanocapy.github.io, which blocks
      // framing / needs its own SW context — goes through Scramjet via /embed.
      const isExternal = (() => {
        if (!/^https?:\/\//.test(game)) return false;
        const origin = new URL(game).origin;
        const api = apiOrigin();
        return origin !== location.origin && !(api && origin === new URL(api).origin);
      })();
      // Only third-party games go through Scramjet. Our own hosting never does:
      // Scramjet refuses to fetch the page's own origin ("attempted to fetch
      // from same origin"), so proxying a game we serve ourselves just
      // produces that error instead of the game.
      const src =
        isExternal && /^https?:\/\//.test(game)
          ? appUrl(`/embed?${launchQuery(game)}`)
          : mediaUrl(game);
      if (frameRef.current) frameRef.current.src = src;
      setLoading(false);
    } else {
      setError("Couldn't load this game.");
      setLoading(false);
    }
  }, [game]);

  useEffect(() => {
    showChrome();
    return () => {
      if (hideTimer.current) window.clearTimeout(hideTimer.current);
    };
  }, [showChrome]);

  const handleBack = () => {
    navigateShell(SCHEME + "g", () => navigate("/g"));
  };

  const handleRefresh = () => {
    const f = frameRef.current;
    if (f && f.src) f.src = f.src;
  };

  const handleFullscreen = () => {
    containerRef.current?.requestFullscreen?.();
  };

  const toggleFav = () => {
    if (!launchId) return;
    setFavs((prev) => {
      const next = prev.includes(launchId)
        ? prev.filter((u) => u !== launchId)
        : [...prev, launchId];
      saveFavs(next);
      pushCloudSave();
      return next;
    });
  };

  return (
    <div
      ref={containerRef}
      className="fixed inset-0 bg-black"
      onMouseMove={showChrome}
      onTouchStart={showChrome}
    >
      <iframe
        ref={frameRef}
        className="w-full h-full border-0"
        allow="autoplay; fullscreen; gamepad; picture-in-picture"
      />

      <AnimatePresence>
        {loading && (
          <motion.div
            initial={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.3 }}
            className="absolute inset-0 z-10 bg-(--bg) flex flex-col items-center justify-center gap-4"
          >
            {img && (
              <img
                src={mediaUrl(img)}
                alt=""
                className="w-20 h-20 rounded-xl border border-(--border-4) object-cover"
              />
            )}
            <div className="flex flex-col items-center gap-1">
              <p className="text-sm font-semibold text-(--bright-text) tracking-tight">
                {name}
              </p>
              <p className="text-xs text-(--text-muted)">Starting…</p>
            </div>
            <div className="flex gap-1 mt-2">
              {[0, 1, 2].map((i) => (
                <motion.span
                  key={i}
                  className="w-1.5 h-1.5 rounded-xl bg-(--text-muted)"
                  animate={{ opacity: [0.3, 1, 0.3] }}
                  transition={{
                    duration: 1.1,
                    repeat: Infinity,
                    delay: i * 0.15,
                  }}
                />
              ))}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {error && (
        <div className="absolute inset-0 z-10 flex items-center justify-center bg-(--bg)">
          <div className="text-center">
            <p className="text-sm text-(--bright-text) mb-1">{error}</p>
            <button
              onClick={handleBack}
              className="mt-3 h-8 px-3 rounded-xl bg-(--bg-2) border border-(--border-4) text-xs font-medium text-(--bright-text) hover:bg-(--bg-3) transition-colors"
            >
              Back to games
            </button>
          </div>
        </div>
      )}

      <AnimatePresence>
        {!loading && !error && chromeVisible && (
          <motion.div
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            transition={{ duration: 0.18 }}
            onMouseEnter={() => {
              if (hideTimer.current) window.clearTimeout(hideTimer.current);
            }}
            onMouseLeave={showChrome}
            className={
              __FERN__
                ? "absolute top-3 left-1/2 -translate-x-1/2 z-20 flex h-10 items-center gap-0.5 rounded-pill border border-(--border-4) bg-(--bg-base)/80 px-1 shadow-[0_14px_32px_rgb(0_0_0/0.4)] backdrop-blur-xl max-sm:max-w-[calc(100%-1.5rem)]"
                : "absolute top-3 left-1/2 -translate-x-1/2 z-20 flex items-center gap-1 h-10 pl-1 pr-2 rounded-xl bg-(--bg-1)/85 backdrop-blur-md border border-(--border-4) shadow-lg max-sm:max-w-[calc(100%-1.5rem)]"
            }
          >
            <button
              onClick={handleBack}
              className={
                __FERN__
                  ? "flex h-8 shrink-0 items-center gap-1.5 rounded-chip pl-2 pr-3 text-[13px] font-medium text-(--text) transition-[background-color,color,scale] hover:bg-(--bg-3) hover:text-(--bright-text) active:scale-95"
                  : "h-8 px-2.5 rounded-xl text-(--text) hover:text-(--bright-text) hover:bg-(--bg-3) transition-colors flex items-center gap-1.5 text-xs font-medium max-sm:shrink-0"
              }
            >
              <ArrowLeft size={__FERN__ ? 16 : 13} strokeWidth={2.2} />
              Back
            </button>
            <span className="w-px h-4 bg-(--border-4)" />
            <span className="text-xs font-medium text-(--bright-text) px-2 truncate max-w-48 max-sm:max-w-32">
              {name}
            </span>
            <span className="w-px h-4 bg-(--border-4)" />
            <button
              onClick={toggleFav}
              className={
                __FERN__
                  ? BTN_ICON
                  : `w-8 h-8 max-sm:shrink-0 rounded-xl flex items-center justify-center transition-colors ${
                      isFav
                        ? "text-(--accent) hover:bg-(--bg-3)"
                        : "text-(--text) hover:text-(--bright-text) hover:bg-(--bg-3)"
                    }`
              }
              title={isFav ? "Unfavorite" : "Favorite"}
            >
              <Star
                size={__FERN__ ? 16 : 13}
                strokeWidth={2.2}
                fill={isFav ? "currentColor" : "none"}
                // Fern's button is the shared recipe, which sets a text
                // colour and a hover one: a third class beside them would not
                // reliably win. A colour on the icon itself does.
                className={__FERN__ && isFav ? "text-(--accent)" : undefined}
              />
            </button>
            <button
              onClick={handleRefresh}
              className={
                __FERN__
                  ? BTN_ICON
                  : "w-8 h-8 max-sm:shrink-0 rounded-xl text-(--text) hover:text-(--bright-text) hover:bg-(--bg-3) transition-colors flex items-center justify-center"
              }
              title="Refresh"
            >
              <RotateCw size={__FERN__ ? 16 : 13} strokeWidth={2.2} />
            </button>
            {/* iPhone Safari has no element fullscreen; the click would do nothing. */}
            {document.fullscreenEnabled && (
              <button
                onClick={handleFullscreen}
                className={
                  __FERN__
                    ? BTN_ICON
                    : "w-8 h-8 max-sm:shrink-0 rounded-xl text-(--text) hover:text-(--bright-text) hover:bg-(--bg-3) transition-colors flex items-center justify-center"
                }
                title="Fullscreen"
              >
                <Maximize2 size={__FERN__ ? 16 : 12} strokeWidth={2.2} />
              </button>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
