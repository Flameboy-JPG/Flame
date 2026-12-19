// Pieces of the Assistant's markdown rendering that build HTML by hand.
//
// The result is assigned to `innerHTML`, and on the SVG build the page is an
// XML document, where that parse is strict: every tag closed, every `&` an
// entity, every attribute value quoted and escaped. Anything that goes into
// that string has to be well-formed XML, not just HTML a browser would forgive.

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** A fenced code block. `inner` is already HTML (escaped text or highlighted
 * spans); `lang` is whatever followed the fence, typed by the model or the
 * user, so it is escaped here: an `&` or `"` in it used to break the markup. */
export function fenceHtml(inner: string, lang: string): string {
  const cls = lang ? ` class="language-${escapeHtml(lang)}"` : "";
  return `<pre class="hljs"><code${cls}>${inner}</code></pre>`;
}
