// What /design-sync bundles for Claude Design: the two homepages and their
// parts, exactly as the app ships them, plus the one wrapper they need outside
// the app. Nothing in src/ imports this file.
import "./kit-globals";
import "./no-analytics";
import "../src/index.css";
// src/App.css, less the bundled fallback fonts: see build-docs.mjs.
import "./pages/app.generated.css";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import DotGrid from "../src/components/DotGrid";
import Starfield from "../src/v2/Starfield";
import { MemoryRouter } from "react-router-dom";
import { loadStyle } from "../src/lib/externals";
import { CHERRI_HOME_HTML, FERN_HOME_HTML } from "./pages/pages.generated";

export { default as CherriHome } from "../src/pages/Home";
export { default as FernNewTab } from "../src/v2/NewTab";
export { default as Dock } from "../src/v2/Dock";
export { default as Starfield } from "../src/v2/Starfield";
export { default as DotGrid } from "../src/components/DotGrid";
export { default as Testimonials } from "../src/components/Testimonials";
export { default as HomeWidgets } from "../src/components/HomeWidgets";
export { LatencyDisplay } from "../src/components/Latency";
export { CHERRI_UI, FERN_UI } from "../src/lib/ui";
// motion's own switch, from the copy of motion the components above use. A
// still picture of a page sets `MotionGlobalConfig.skipAnimations = true` so
// an entrance animation is drawn at its end instead of its first frame.
export { MotionGlobalConfig } from "motion/react";

// The radius values src/main.tsx writes on the shadow host for each site.
// Copied, not imported: main.tsx mounts the app as a side effect. Re-read it
// when a radius there changes.
const RADII: Record<"cherri" | "fern", Record<string, string>> = {
  fern: {
    "--radius-md": ".875rem",
    "--radius-lg": "1.125rem",
    "--radius-xl": "1.5rem",
    "--radius-2xl": "2rem",
  },
  cherri: {
    "--radius-md": ".375rem",
    "--radius-lg": ".5rem",
    "--radius-xl": ".75rem",
    "--radius-2xl": "1.125rem",
    "--radius-3xl": "1rem",
    "--radius-4xl": "1.25rem",
    "--radius-pill": ".75rem",
    "--radius-chip": ".5rem",
  },
};

// applyGoogleFont() in src/lib/settings.ts: the look's default face, on both
// sites while __FERN__ is on for both.
const FONT_HREF =
  "https://fonts.googleapis.com/css2?family=Google+Sans+Flex:wght@400..800&display=swap";
const FONT_STACK = '"Google Sans Flex", ui-sans-serif, system-ui, sans-serif';
// NewTab.tsx's WORDMARK_FONT: the four glyphs of the script wordmark.
const WORDMARK_FONT_HREF =
  "https://fonts.googleapis.com/css2?family=Euphoria+Script&text=efnr&display=block";

// A whole home screen (shell and new tab) as its real build rendered it at
// 1440x900: the DOM photographed by snapshot-pages.mjs, drawn back as it was.
// A still picture, so nothing in it is live, except the backdrop: a canvas has
// no markup to photograph, so the real part is mounted where it stood (`root`
// names the part's outermost element, when that is not the canvas itself).
// The markup's own outer <div> carries the theme, radii and font, so it needs
// no SiteFrame.
function builtPage(html: string, fonts: string[], backdrop: ReactNode, root?: string) {
  // One object for every render: handed a fresh one, React writes the markup
  // again and wipes the backdrop's holder out of it.
  const markup = { __html: html };
  return function BuiltPage({ className, style }: { className?: string; style?: CSSProperties }) {
    const ref = useRef<HTMLDivElement>(null);
    const [slot, setSlot] = useState<HTMLElement | null>(null);
    useEffect(() => {
      for (const href of fonts) void loadStyle(href);
      const canvas = ref.current?.querySelector("[data-canvas]");
      const old = (root && canvas?.closest(root)) || canvas;
      if (!old) return;
      // display:contents, so the part is laid out against the same box and in
      // the same paint order as the element it replaces.
      const holder = document.createElement("div");
      holder.style.display = "contents";
      old.replaceWith(holder);
      setSlot(holder);
    }, []);
    return (
      <>
        <div ref={ref} className={className} style={style} dangerouslySetInnerHTML={markup} />
        {slot && createPortal(backdrop, slot)}
      </>
    );
  };
}
export const CherriHomePage = builtPage(
  CHERRI_HOME_HTML,
  [FONT_HREF],
  // As src/pages/Home.tsx mounts it.
  <DotGrid dotSize={2} gap={32} baseColor="#ffffff10" className="z-0 fixed" />,
  "section",
);
export const FernHomePage = builtPage(FERN_HOME_HTML, [FONT_HREF, WORDMARK_FONT_HREF], <Starfield />);

/**
 * One site's frame: does on a <div> what the app does on its shadow host and
 * on <html> (theme attribute, radius remap, font), and supplies the router the
 * pages read. Everything from this kit renders inside one.
 *
 * It is a containing block, so the homepages' `fixed inset-0` layers fill the
 * frame and not the window: give it a height (default: the viewport's).
 */
export function SiteFrame({
  site,
  theme,
  children,
  className,
  style,
}: {
  site: "cherri" | "fern";
  /** A `[data-theme]` id from src/App.css. Default: `cherri` or, on Fern, `mint`. */
  theme?: string;
  children?: ReactNode;
  className?: string;
  style?: CSSProperties;
}) {
  useEffect(() => {
    void loadStyle(FONT_HREF);
  }, []);
  return (
    <MemoryRouter>
      <div
        data-theme={theme ?? (site === "fern" ? "mint" : "cherri")}
        data-site={site}
        className={className}
        style={{
          position: "relative",
          contain: "layout",
          overflow: "hidden",
          height: "100vh",
          background: "var(--bg)",
          color: "var(--text)",
          "--cherri-font": FONT_STACK,
          fontFamily: FONT_STACK,
          ...RADII[site],
          ...style,
        } as CSSProperties}
      >
        {children}
      </div>
    </MemoryRouter>
  );
}
