import { useCallback } from "react";
import { useNavigate } from "react-router-dom";

// A "back" that actually goes somewhere. `navigate(-1)` / `history.back()`
// silently do nothing when the current page is the first entry in the
// session's history — which is exactly what happens when a page is opened via
// a direct link, a new tab, or an external referrer. React Router stamps each
// entry it creates with an `idx` in history.state; idx === 0 means there is no
// in-app entry behind us, so we fall back to a real route instead.
export function useSafeBack(fallback: string = "/") {
  const navigate = useNavigate();
  return useCallback(() => {
    const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
    if (idx > 0) {
      navigate(-1);
    } else {
      navigate(fallback, { replace: true });
    }
  }, [navigate, fallback]);
}
