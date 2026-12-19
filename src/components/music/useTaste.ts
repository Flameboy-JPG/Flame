import { useEffect, useState } from "react";
import { getTaste, onTasteChange, peekTaste, type TasteSummary } from "../../lib/taste";

/** The listener's taste: the cached copy at once, the server's on mount, and
 * again whenever the cached copy changes (feedback, a clear, a refetch). null
 * for a guest. Read through peekTaste(), which keeps the last good copy when a
 * refetch fails; getTaste() caches, so a mount costs no request once the first
 * has landed. */
export function useTaste(): TasteSummary | null {
  const [taste, setTaste] = useState(peekTaste);
  useEffect(() => {
    const sync = () => setTaste(peekTaste());
    const off = onTasteChange(sync);
    void getTaste().then(sync, sync);
    return off;
  }, []);
  return taste;
}
