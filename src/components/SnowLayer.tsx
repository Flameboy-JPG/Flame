import { Suspense, lazy, useEffect, useState } from "react";
import { useReducedMotion } from "motion/react";
import { onSettingsChange, readSettings } from "../lib/settings";
import { usePerfMode } from "../lib/perfMode";

// Lazy, so nobody with snow off downloads or parses the canvas code.
const SnowCanvas = lazy(() => import("./SnowCanvas"));

/** Falling snow over the shell while the `snow` setting is on. */
export default function SnowLayer() {
  const [on, setOn] = useState(() => readSettings().snow);
  // A boolean, so every other settings write leaves the state as it was and
  // React skips the render.
  useEffect(() => onSettingsChange((s) => setOn(s.snow)), []);
  // Reduced motion gets no snow at all: a still scatter of dots over the page
  // reads as dirt on the screen.
  const still = useReducedMotion();
  // A canvas redrawn every frame: the first thing performance mode drops.
  const perf = usePerfMode();
  if (!on || still || perf) return null;
  return (
    <Suspense fallback={null}>
      <SnowCanvas />
    </Suspense>
  );
}
