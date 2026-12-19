import { useEffect, useRef, type ReactNode } from "react";
import { SiteFrame, Testimonials } from "cherri-v3";

// The avatars are `loading="lazy"` and the marquee keeps half of them clipped
// out of view, so they never start loading, and the capture harness, which
// awaits img.decode() on every image, never finishes. Asking for them eagerly
// lets each one settle (here, as a 404: the files are on the site).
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

// With the edge fade the home gives it.
export const Home = () => (
  <SiteFrame site="cherri" style={{ height: 180, display: "flex", alignItems: "center" }}>
    <Eager>
      <div className="w-full mask-x-from-90% mask-x-to-100%">
        <Testimonials />
      </div>
    </Eager>
  </SiteFrame>
);

export const Light = () => (
  <SiteFrame site="cherri" theme="light" style={{ height: 180, display: "flex", alignItems: "center" }}>
    <Eager>
      <div className="w-full mask-x-from-90% mask-x-to-100%">
        <Testimonials />
      </div>
    </Eager>
  </SiteFrame>
);
