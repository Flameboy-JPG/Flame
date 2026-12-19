// Read from the prototype when this module first runs, before any proxied
// frame exists to patch it. Safe to repeat: the shield below only sets own
// properties on the history instance and never writes to the prototype.
const store = { ps: History.prototype.pushState, rs: History.prototype.replaceState };

export function shieldParentHistory(): void {
  const h = history;
  try {
    Object.defineProperty(h, "pushState", {
      value: store.ps.bind(h),
      configurable: true,
      writable: true,
    });
    Object.defineProperty(h, "replaceState", {
      value: store.rs.bind(h),
      configurable: true,
      writable: true,
    });
  } catch {}
}

shieldParentHistory();
