import { useEffect, useRef, type ReactNode } from "react";
import { CherriHome, SiteFrame } from "cherri-v3";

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

export const Cherri = () => (
  <SiteFrame site="cherri">
    <Eager>
      <CherriHome />
    </Eager>
  </SiteFrame>
);

export const Light = () => (
  <SiteFrame site="cherri" theme="light">
    <Eager>
      <CherriHome />
    </Eager>
  </SiteFrame>
);

export const Mono = () => (
  <SiteFrame site="cherri" theme="mono">
    <Eager>
      <CherriHome />
    </Eager>
  </SiteFrame>
);
