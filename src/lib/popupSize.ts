// How big an extension's popup asks to be. Chrome sizes the popup window to
// the page's preferred size; a frame has to work that out from what the page
// laid out inside the size the frame already has.

export interface AxisMeasure {
  /** The frame's own size on this axis: what the page was laid out in. */
  viewport: number;
  /** The root element's box (getBoundingClientRect). */
  root: number;
  /** The root's scroll extent, which is never under the viewport. */
  rootScroll: number;
  /** The body's box plus its margins, or 0 with no body. */
  body: number;
  /** The body's scroll extent plus its margins, or 0 with no body. */
  bodyScroll: number;
}

/**
 * The extent the page wants on one axis, before any clamp.
 *
 * A root exactly the size of the viewport is only filling it (every root does
 * across, and `height: 100%` does down), so it says nothing and the body is
 * asked instead: a popup that sets `body { width: 300px }` in a wider frame
 * wants 300. Content spilling out of the viewport always counts.
 */
export function preferredExtent(m: AxisMeasure): number {
  const body = Math.max(m.body, m.bodyScroll);
  let want = Math.max(body, Math.round(m.root) === Math.round(m.viewport) ? 0 : m.root);
  if (m.rootScroll > m.viewport) want = Math.max(want, m.rootScroll);
  // Nothing measurable yet (an empty document): leave the frame as it is.
  return Math.ceil(want > 0 ? want : m.viewport);
}

/** Reads both axes off a popup's document. */
export function preferredPopupSize(doc: Document): { width: number; height: number } | null {
  const root = doc.documentElement;
  const view = doc.defaultView;
  if (!root || !view) return null;
  const rect = root.getBoundingClientRect();
  const body = doc.body;
  const margin = body ? view.getComputedStyle(body) : null;
  const mx = margin ? (parseFloat(margin.marginLeft) || 0) + (parseFloat(margin.marginRight) || 0) : 0;
  const my = margin ? (parseFloat(margin.marginTop) || 0) + (parseFloat(margin.marginBottom) || 0) : 0;
  return {
    width: preferredExtent({
      viewport: view.innerWidth,
      root: rect.width,
      rootScroll: root.scrollWidth,
      body: body ? body.offsetWidth + mx : 0,
      bodyScroll: body ? body.scrollWidth + mx : 0,
    }),
    height: preferredExtent({
      viewport: view.innerHeight,
      root: rect.height,
      rootScroll: root.scrollHeight,
      body: body ? body.offsetHeight + my : 0,
      bodyScroll: body ? body.scrollHeight + my : 0,
    }),
  };
}
