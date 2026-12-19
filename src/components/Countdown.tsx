import { useRef, useState } from "react";
import { useVisiblePoll } from "../hooks/useVisiblePoll";
import { formatTimeLeft } from "../lib/shop";

// Its own leaf so the minute tick re-renders this text and nothing else on
// the shop page, and stops while the tab is hidden.
export default function Countdown({ endsAt, className = "" }: { endsAt: string; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [now, setNow] = useState(() => Date.now());
  useVisiblePoll(() => setNow(Date.now()), 60_000, ref);
  return (
    <span ref={ref} className={className}>
      {formatTimeLeft(endsAt, now)}
    </span>
  );
}
