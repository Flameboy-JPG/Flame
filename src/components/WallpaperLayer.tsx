import { createContext, useContext, useEffect, useState, type CSSProperties } from "react";
import { onSettingsChange, readSettings } from "../lib/settings";
import { usePerfMode } from "../lib/perfMode";

/**
 * True when an ancestor (the browser shell in App.tsx) already paints the
 * wallpaper for the whole document. Home renders inside the shell as an
 * internal tab *and* standalone at /h, so it consults this to avoid stacking a
 * second identical layer on top of the shell's.
 */
const WallpaperHoisted = createContext(false);

export const WallpaperProvider = WallpaperHoisted.Provider;

export function useWallpaperHoisted(): boolean {
  return useContext(WallpaperHoisted);
}

/**
 * The user's new-tab wallpaper, as a fixed full-viewport layer behind
 * everything.
 *
 * This used to live inside the Home page, which meant it only existed while
 * the new tab was mounted — switch to a proxied site or /music and there was
 * nothing behind the glass. Mounting it at the shell level keeps it painted
 * for every tab, which is what glass mode needs to look like anything.
 *
 * It sits at -z-10 so the root element's own background still shows through
 * when the user has set no wallpaper.
 */
export default function WallpaperLayer() {
  const [background, setBackground] = useState(() => readSettings().background);

  useEffect(() => onSettingsChange((s) => setBackground(s.background)), []);
  // A blur over a full-screen image is repainted with every layer above it.
  const perf = usePerfMode();

  if (background.type === "none") return null;
  const blur = perf ? 0 : background.blur;

  const style: CSSProperties = {};
  if (background.type === "image" && background.value) {
    style.backgroundImage = `url("${background.value}")`;
    style.backgroundSize = "cover";
    style.backgroundPosition = "center";
  } else if (background.type === "color" && background.value) {
    style.backgroundColor = background.value;
  }
  // Overscan past the viewport so the blur doesn't fade to transparent at the
  // edges.
  style.inset = -(blur * 2 + 20);
  style.filter = blur ? `blur(${blur}px)` : undefined;
  style.opacity = background.opacity / 100;

  return (
    <div className="fixed inset-0 -z-10 overflow-hidden pointer-events-none">
      <div className="absolute" style={style} />
    </div>
  );
}
