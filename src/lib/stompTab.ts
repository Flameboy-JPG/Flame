// The shell's handle on a tab that runs on the second engine. The engine's own
// module (stompEngine.ts) is large and most visits never open a tab on it, so
// it is imported when the first one asks, and what the tab is told to do in the
// meantime waits here. Only types come from that module, which keeps it out of
// the entry bundle.
import type { StompTabEvents, StompTabFrame } from "./stompEngine";

export type { StompTabEvents, StompTabFrame };

/** Whether new tabs open on the second engine. The SVG and loader builds do not carry it. */
export function stompChosen(engine: string): boolean {
  const portable = typeof __PORTABLE__ === "boolean" && __PORTABLE__;
  return engine === "stomp" && !portable;
}

declare const __PORTABLE__: boolean;

/**
 * `onFail` is called once if the engine cannot start (with its coded fault),
 * and the caller opens the tab on the first engine instead.
 */
export function openStompTab(
  element: HTMLIFrameElement,
  events: StompTabEvents,
  onFail: (err: unknown) => void,
): StompTabFrame {
  let inner: StompTabFrame | null = null;
  let disposed = false;
  const waiting: ((f: StompTabFrame) => void)[] = [];
  const later = (work: (f: StompTabFrame) => void) => (inner ? work(inner) : void waiting.push(work));

  import("./stompEngine").then(
    (engine) => {
      if (disposed) return;
      inner = engine.openStompTab(element, events, onFail);
      for (const work of waiting.splice(0)) work(inner);
    },
    (err: unknown) => {
      if (!disposed) onFail(err);
    },
  );

  return {
    element,
    go: (url) => later((f) => f.go(url)),
    back: () => later((f) => f.back()),
    forward: () => later((f) => f.forward()),
    reload: () => later((f) => f.reload()),
    dispose: () => {
      disposed = true;
      waiting.length = 0;
      inner?.dispose();
    },
  };
}
