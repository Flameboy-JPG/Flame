/** Puts `text` on the clipboard. Never throws, and says whether it landed:
 * the browser refuses a copy in a cloaked about:blank, in a frame without the
 * clipboard-write permission and on a page that is not a secure context, where
 * `navigator.clipboard` is missing altogether and the call throws before it
 * returns a promise. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
