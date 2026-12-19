import { useRef } from "react";
import { motion } from "motion/react";
import { RotateCcw, Power } from "lucide-react";
import {
  EQ_LABELS,
  EQ_PRESETS,
  type EqualizerState,
} from "../../hooks/useEqualizer";
import { clamp } from "../../lib/clamp";

const MAX_GAIN = 12;

interface Props {
  eq: EqualizerState;
}

export default function EqualizerPanel({ eq }: Props) {
  const { enabled, gains, preset, setEnabled, setGain, applyPreset, reset } = eq;

  const draggingBand = useRef<number | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);

  const gainToPercent = (db: number) => ((MAX_GAIN - db) / (2 * MAX_GAIN)) * 100;
  const percentToGain = (pct: number) =>
    Math.round((MAX_GAIN - (pct / 100) * 2 * MAX_GAIN) * 10) / 10;

  function handleTrackPointer(e: React.PointerEvent, band: number) {
    e.currentTarget.setPointerCapture(e.pointerId);
    draggingBand.current = band;
    updateGainFromEvent(e, band);
  }

  function handlePointerMove(e: React.PointerEvent, band: number) {
    if (draggingBand.current !== band) return;
    updateGainFromEvent(e, band);
  }

  function handlePointerUp() {
    draggingBand.current = null;
  }

  function updateGainFromEvent(e: React.PointerEvent, band: number) {
    const el = e.currentTarget as HTMLElement;
    const rect = el.getBoundingClientRect();
    const pct = clamp(((e.clientY - rect.top) / rect.height) * 100, 0, 100);
    const db = clamp(percentToGain(pct), -MAX_GAIN, MAX_GAIN);
    setGain(band, db);
  }

  return (
    <div className="flex flex-col gap-4 select-none">
      {}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <button
            onClick={() => setEnabled(!enabled)}
            className={`flex items-center gap-1.5 h-8 px-3 rounded-lg text-sm font-medium transition-all ${
              enabled
                ? "bg-white/20 text-white"
                : "bg-(--bg-2) text-(--text-muted) hover:text-(--bright-text)"
            }`}
          >
            <Power size={13} />
            {enabled ? "On" : "Off"}
          </button>

          <select
            value={preset}
            onChange={(e) => applyPreset(e.target.value)}
            disabled={!enabled}
            className="h-8 px-2 rounded-lg bg-(--bg-2) border border-(--border-4) text-sm text-(--bright-text) disabled:opacity-50 disabled:pointer-events-none outline-none cursor-pointer"
          >
            {preset === "custom" && (
              <option value="custom">Custom</option>
            )}
            {Object.entries(EQ_PRESETS).map(([key, p]) => (
              <option key={key} value={key}>{p.name}</option>
            ))}
          </select>
        </div>

        <button
          aria-label="Reset to flat"
          onClick={reset}
          disabled={!enabled}
          className="h-8 w-8 flex items-center justify-center rounded-lg bg-(--bg-2) text-(--text-muted) hover:text-(--bright-text) disabled:opacity-50 disabled:pointer-events-none transition-colors"
          title="Reset to flat"
        >
          <RotateCcw size={13} />
        </button>
      </div>

      {}
      <div
        ref={trackRef}
        className={`flex gap-1 transition-opacity duration-200 ${!enabled ? "opacity-30 pointer-events-none" : ""}`}
      >
        {gains.map((db, i) => (
          <div key={i} className="flex flex-col items-center gap-1.5 flex-1 min-w-0">
            {}
            <span className="text-[10px] tabular-nums text-(--text-muted) h-5 flex items-center">
              {db === 0 ? "0" : db > 0 ? `+${db.toFixed(db % 1 === 0 ? 0 : 1)}` : db.toFixed(db % 1 === 0 ? 0 : 1)}
            </span>

            {}
            <div
              className="relative w-full h-32 cursor-ns-resize touch-none"
              onPointerDown={(e) => handleTrackPointer(e, i)}
              onPointerMove={(e) => handlePointerMove(e, i)}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
            >
              {}
              <div className="absolute inset-x-1/2 -translate-x-1/2 w-[3px] inset-y-0 rounded-full bg-(--bg-3)" />

              {}
              <div className="absolute inset-x-0 top-1/2 h-px bg-(--border-4)" />

              {}
              {db !== 0 && (
                <div
                  className="absolute inset-x-1/2 -translate-x-1/2 w-[3px] rounded-full bg-white"
                  style={
                    db > 0
                      ? {
                          bottom: `${50}%`,
                          top: `${gainToPercent(db)}%`,
                        }
                      : {
                          top: `${50}%`,
                          bottom: `${100 - gainToPercent(db)}%`,
                        }
                  }
                />
              )}

              {}
              <motion.div
                className="absolute inset-x-1/2 -translate-x-1/2 -translate-y-1/2 w-3.5 h-3.5 rounded-full bg-white shadow-md ring-2 ring-white/30"
                style={{ top: `${gainToPercent(db)}%` }}
                animate={{ scale: draggingBand.current === i ? 1.3 : 1 }}
                transition={{ duration: 0.1 }}
              />
            </div>

            {}
            <span className="text-[10px] text-(--text-muted) tabular-nums">{EQ_LABELS[i]}</span>
          </div>
        ))}
      </div>

      {}
      <div className="flex justify-between text-[10px] text-(--border-4) tabular-nums -mt-2 px-0">
        <span>+{MAX_GAIN}dB</span>
        <span>0</span>
        <span>-{MAX_GAIN}dB</span>
      </div>
    </div>
  );
}
