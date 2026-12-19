import { useLatency } from "../hooks/useLatency";
import { VERSION_LABEL } from "../lib/version";

export function LatencyDisplay() {
  const pageLatency = useLatency();

  return (
    <div className="fixed right-5 text-xs bottom-5 z-50 pointer-events-none opacity-25 text-right text-(--text)">
      <p>Page: {pageLatency} ms</p>
      <p>{VERSION_LABEL}</p>
    </div>
  );
}
