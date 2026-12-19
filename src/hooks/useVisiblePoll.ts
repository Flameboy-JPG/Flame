import { useEffect, useRef, type RefObject } from "react";
import { pollMs } from "../lib/perfMode";

/**
 * Calls `tick` every `ms` while `rootRef` is actually on screen; `ms` null
 * stops it. A hidden shell tab is display:none but its React root keeps
 * running, so without the offsetParent check every open staff page would
 * keep polling from the background on a Chromebook.
 */
export function useVisiblePoll(tick: () => void, ms: number | null, rootRef: RefObject<HTMLElement | null>) {
  const tickRef = useRef(tick);
  useEffect(() => {
    tickRef.current = tick;
  });
  useEffect(() => {
    if (ms === null) return;
    const timer = setInterval(() => {
      if (document.visibilityState !== "visible" || !rootRef.current?.offsetParent) return;
      tickRef.current();
    }, pollMs(ms));
    return () => clearInterval(timer);
  }, [ms, rootRef]);
}
