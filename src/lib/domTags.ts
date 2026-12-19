// Element-name checks that hold in both kinds of document. In an HTML document
// `tagName` is upper-cased ("INPUT"); the SVG build runs as an XML document
// (index.svg on a CDN), where it keeps the case the element was created with
// ("input"), so an `=== "INPUT"` test is quietly false for every element there
// and the app can't tell the person is typing. `localName` is the same in both.

type Named = { localName: string };

export function tagIs(el: Named | null | undefined, ...names: string[]): boolean {
  if (!el) return false;
  const have = el.localName.toLowerCase();
  return names.some((n) => n.toLowerCase() === have);
}

/** Somewhere keystrokes are text, not shortcuts. */
export function isTypingElement(el: (Named & { isContentEditable?: boolean }) | null | undefined): boolean {
  return tagIs(el, "input", "textarea", "select") || !!el?.isContentEditable;
}
