import type { RefObject } from "react";
import { pollMs } from "./perfMode";

/**
 * setInterval for a poll that only matters while `rootRef` is on screen.
 * `runNow` also asks for one run straight away. Returns the stop function.
 *
 * A hidden shell tab is display:none with document.visibilityState still
 * "visible", so the test is the root's offsetParent (as in useVisiblePoll).
 * A run that falls while hidden is owed and paid once when the root is back:
 * no event fires for a tab switch, but the root's box reappearing is a resize.
 * Paying only what is owed means flicking between tabs never fetches more
 * than a tab left open would.
 */
export function pollWhileShown(
  rootRef: RefObject<HTMLElement | null>,
  tick: () => void,
  ms: number,
  runNow = false,
): () => void {
  let owed = runNow;
  const pay = () => {
    if (!owed || document.visibilityState !== "visible" || !rootRef.current?.offsetParent) return;
    owed = false;
    tick();
  };
  const timer = setInterval(() => {
    owed = true;
    pay();
  }, pollMs(ms));
  document.addEventListener("visibilitychange", pay);
  const observer = new ResizeObserver(pay);
  if (rootRef.current) observer.observe(rootRef.current);
  pay();
  return () => {
    clearInterval(timer);
    document.removeEventListener("visibilitychange", pay);
    observer.disconnect();
  };
}

/**
 * Tells `onChange` whether `rootRef` is on screen: once straight away, then
 * on every change. Same test and the same two signals as pollWhileShown (a
 * shell tab going display:none is a resize to nothing; coming back is one
 * too). Returns the stop function.
 *
 * The resize is the only signal a shell tab switch gives. Chat holds its
 * stream back while this says hidden, so one missed resize would freeze the
 * message list for good: while hidden it looks again every `recheckMs`.
 */
export function watchShown(
  rootRef: RefObject<HTMLElement | null>,
  onChange: (shown: boolean) => void,
  recheckMs = 5000,
): () => void {
  let last: boolean | null = null;
  const check = () => {
    const shown = document.visibilityState === "visible" && !!rootRef.current?.offsetParent;
    if (shown === last) return;
    last = shown;
    onChange(shown);
  };
  const timer = setInterval(() => {
    if (last === false) check();
  }, recheckMs);
  document.addEventListener("visibilitychange", check);
  const observer = new ResizeObserver(check);
  if (rootRef.current) observer.observe(rootRef.current);
  check();
  return () => {
    clearInterval(timer);
    document.removeEventListener("visibilitychange", check);
    observer.disconnect();
  };
}
