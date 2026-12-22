import { useEffect, useRef, type ReactNode } from "react";
import { FlameHome, SiteFrame } from "flame-v3";

// See previews/Testimonials.tsx: the marquee's lazy avatars never start
// loading while clipped, and the capture harness waits on every image.
function Eager({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const eager = () => el.querySelectorAll("img").forEach((img) => (img.loading = "eager"));
    eager();
    // The marquee mounts its two copies after it has measured itself.
    const seen = new MutationObserver(eager);
    seen.observe(el, { childList: true, subtree: true });
    return () => seen.disconnect();
  }, []);
  return (
    <div ref={ref} style={{ display: "contents" }}>
      {children}
    </div>
  );
}

export const Flame = () => (
  <SiteFrame site="flame">
    <Eager>
      <FlameHome />
    </Eager>
  </SiteFrame>
);

export const Light = () => (
  <SiteFrame site="flame" theme="light">
    <Eager>
      <FlameHome />
    </Eager>
  </SiteFrame>
);

export const Mono = () => (
  <SiteFrame site="flame" theme="mono">
    <Eager>
      <FlameHome />
    </Eager>
  </SiteFrame>
);
