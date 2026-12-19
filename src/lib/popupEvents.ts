/**
 * Popups caught inside a proxied frame, on their way to becoming Cherri tabs.
 *
 * Its own module because more than one page creates frames: the browser shell
 * subscribes and opens a tab, while /embed can run standalone with nothing
 * listening. Blocking the escape is the win there regardless -- a popup ad that
 * goes nowhere beats one that opens unproxied in a real tab.
 */
const listeners: Array<(url: string) => void> = [];

export const popupEvents = {
  subscribe(cb: (url: string) => void) {
    listeners.push(cb);
    return () => {
      const at = listeners.indexOf(cb);
      if (at >= 0) listeners.splice(at, 1);
    };
  },
  /** Returns how many handlers took it, so callers can fall back when none do. */
  emit(url: string): number {
    listeners.forEach((cb) => cb(url));
    return listeners.length;
  },
};
