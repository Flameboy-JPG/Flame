// The AI page's "working on it": a three by three lattice of dots with a wave
// going round it, the word for what is happening, and a stopwatch. When the
// answer lands the wave gives way to a tick and the time it took; when it
// fails, a cross. After React Bits' LatticeLoader, built on this app's tokens
// and with none of its code.
//
// It loops, which the rest of Fern's motion does not: only while `status` is
// "working", so only while something is being waited for, and a hidden tab
// (display: none) runs no CSS animation at all.
import { useEffect, useLayoutEffect, useRef, useState } from "react";

export type LatticeStatus = "working" | "done" | "error";

// When each dot lights, in steps, going round the outside; the middle is a
// hole. One lap is eight steps (the 864ms spelled out in the class below,
// where Tailwind can read it), so there is a breath between laps.
const ORBIT: readonly (number | null)[] = [0, 1, 2, 7, null, 3, 6, 5, 4];
const STEP_MS = 108;
// Which dots draw the tick and the cross.
const MARK: Record<Exclude<LatticeStatus, "working">, readonly number[]> = {
  done: [2, 3, 5, 7],
  error: [0, 2, 4, 6, 8],
};

const clock = (tenths: number) =>
  tenths < 600
    ? `${(tenths / 10).toFixed(1)}s`
    : `${Math.floor(tenths / 600)}m ${((tenths % 600) / 10).toFixed(1)}s`;

export default function Lattice({
  status,
  label = "Thinking",
  doneLabel = "Done in",
  errorLabel = "Failed after",
}: {
  status: LatticeStatus;
  label?: string;
  doneLabel?: string;
  errorLabel?: string;
}) {
  const time = useRef<HTMLSpanElement>(null);
  const tenths = useRef(0);
  // The mark that was last asked for, so a tick does not turn into a cross
  // on its way out when the next question starts the wave again.
  const [mark, setMark] = useState<"done" | "error">("done");
  if (status !== "working" && status !== mark) setMark(status);

  // The stopwatch writes its own text: ten renders a second for a number
  // would be ten renders of the page around it.
  useLayoutEffect(() => {
    const el = time.current;
    if (status !== "working" || !el) return;
    const from = performance.now();
    const paint = () => {
      tenths.current = Math.floor((performance.now() - from) / 100);
      // Not while its tab is behind another one: nothing can see it.
      if (el.offsetParent) el.textContent = clock(tenths.current);
    };
    tenths.current = 0;
    el.textContent = clock(0);
    const timer = setInterval(paint, 100);
    return () => {
      clearInterval(timer);
      // The last word, whether or not the tab was in front for it.
      el.textContent = clock(tenths.current);
    };
  }, [status]);

  // Said once per change, not ten times a second.
  const [spoken, setSpoken] = useState("");
  useEffect(() => {
    setSpoken(
      status === "working"
        ? `${label}, in progress`
        : `${status === "done" ? doneLabel : errorLabel} ${clock(tenths.current)}`,
    );
  }, [status, label, doneLabel, errorLabel]);

  const working = status === "working";
  const word = (text: string, on: boolean) => (
    <span
      className={`whitespace-nowrap transition-[opacity,filter] duration-200 motion-reduce:blur-none ${
        on ? "opacity-100 blur-none" : "absolute top-0 left-0 opacity-0 blur-[2px]"
      }`}
    >
      {text}
    </span>
  );

  return (
    <span role="status" className="relative inline-flex items-center gap-2.5 text-[13px] leading-none text-(--text)">
      <span aria-hidden="true" className="grid shrink-0">
        <span
          className={`col-start-1 row-start-1 grid grid-cols-3 gap-0.5 transition-opacity duration-200 ${working ? "" : "opacity-0"}`}
        >
          {ORBIT.map((at, i) => (
            <span
              key={i}
              className={`size-1.5 rounded-full bg-current ${
                at === null
                  ? "opacity-[0.07]"
                  : `opacity-15 animate-[latticeOn_864ms_cubic-bezier(0.77,0,0.175,1)_infinite] motion-reduce:[animation-delay:0ms]! motion-reduce:[animation-duration:1400ms]! ${
                      working ? "" : "[animation-play-state:paused]"
                    }`
              }`}
              style={at === null ? undefined : { animationDelay: `${Math.round(at * STEP_MS)}ms` }}
            />
          ))}
        </span>
        <span
          className={`col-start-1 row-start-1 grid grid-cols-3 gap-0.5 transition-[opacity,scale] duration-200 ${
            working ? "scale-90 opacity-0" : "scale-100 opacity-100"
          }`}
        >
          {ORBIT.map((_, i) => (
            <span
              key={i}
              className={`size-1.5 rounded-full transition-[opacity,background-color] duration-200 ${
                MARK[mark].includes(i)
                  ? mark === "done"
                    ? "bg-emerald-400"
                    : "bg-rose-400"
                  : "bg-current opacity-15"
              }`}
            />
          ))}
        </span>
      </span>
      <span aria-hidden="true" className="relative inline-block font-medium">
        {word(label, working)}
        {word(doneLabel, status === "done")}
        {word(errorLabel, status === "error")}
      </span>
      <span ref={time} aria-hidden="true" className="font-mono text-xs tabular-nums text-(--text-muted)">
        0.0s
      </span>
      <span className="sr-only">{spoken}</span>
    </span>
  );
}
