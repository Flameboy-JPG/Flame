import { useEffect, useState } from "react";

/** How long the document took to load, in ms. */
export function useLatency() {
  const [pageLatency, setPageLatency] = useState<number>(0);

  useEffect(() => {
    const entry = performance.getEntriesByType(
      "navigation",
    )[0] as PerformanceNavigationTiming;
    if (entry) {
      setPageLatency(Math.round(entry.loadEventEnd - entry.startTime));
    } else {
      setPageLatency(Math.round(performance.now()));
    }
  }, []);

  return pageLatency;
}
