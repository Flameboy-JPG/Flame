import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Check, GripVertical, MoveDiagonal2, Plus, X } from "lucide-react";
import { animate, motion, useMotionValue } from "motion/react";
import { useVisiblePoll } from "../hooks/useVisiblePoll";
import {
  DEFAULT_SIZE,
  MAX_NOTE_LENGTH,
  MAX_TODO_LENGTH,
  WIDGETS,
  WIDGET_COLUMNS,
  addTodo,
  moveItem,
  snapSize,
  type Todo,
  type WidgetId,
  type WidgetSize,
} from "../lib/homeWidgets";
import { onSettingsChange, patchSettings, readSettings, type Settings } from "../lib/settings";

// The new tab's widgets. Each one is drawn on the wallpaper like the rest of
// the page, so each card is a glass-pane with a tinted surface; which ones
// show, and what they hold, is in the settings blob (homeWidgets.ts).

const CARD =
  "glass-pane flex h-full min-w-0 flex-col rounded-xl border border-(--border-4) bg-(--bg-2)/80 p-3 text-left";
const TITLE = "mb-2 text-[10px] uppercase tracking-wide text-(--text-muted)";
// Shown on hover, and always on touch, where nothing hovers. touch-none so a
// drag on a phone moves the card instead of scrolling the page.
const HANDLE =
  "absolute z-10 flex h-6 w-6 touch-none items-center justify-center rounded-md text-(--text-muted) opacity-0 transition-colors hover:bg-(--bg-3) hover:text-(--bright-text) focus-visible:opacity-100 group-hover:opacity-100 touch:opacity-100";
const SPRING = { type: "spring", duration: 0.35, bounce: 0.15 } as const;
// Ignore hits for a moment after a swap: the cards are still sliding, and the
// pointer resting on the edge of one would swap them straight back.
const SWAP_COOLDOWN_MS = 180;

const sizeOf = (sizes: Settings["homeWidgetSizes"], id: WidgetId) => sizes[id] ?? DEFAULT_SIZE;
// A share of the row's width, not a fixed width, so three one-column cards
// fill the row exactly at any window width. Percentages here are of the row.
const widthOf = (w: number) => `calc(${w} * (100% - ${WIDGET_COLUMNS - 1} * 0.5rem) / ${WIDGET_COLUMNS} + ${w - 1} * 0.5rem)`;
const heightOf = (h: number) => `calc(${h} * 11rem + ${h - 1} * 0.5rem)`;

interface Drag {
  id: WidgetId;
  /** Where in the card it was picked up, so it stays under the pointer there. */
  grabX: number;
  grabY: number;
}

export default function HomeWidgets() {
  const [widgets, setWidgets] = useState<WidgetId[]>(() => readSettings().homeWidgets);
  const [sizes, setSizes] = useState(() => readSettings().homeWidgetSizes);
  const [drag, setDrag] = useState<Drag | null>(null);
  const cards = useRef(new Map<WidgetId, HTMLDivElement>());
  const rowRef = useRef<HTMLDivElement>(null);
  const x = useMotionValue(0);
  const y = useMotionValue(0);
  const pointer = useRef({ x: 0, y: 0 });
  const lastSwap = useRef(0);

  useEffect(
    () =>
      onSettingsChange((s) => {
        setWidgets((prev) => (sameList(prev, s.homeWidgets) ? prev : s.homeWidgets));
        setSizes((prev) => (JSON.stringify(prev) === JSON.stringify(s.homeWidgetSizes) ? prev : s.homeWidgetSizes));
      }),
    [],
  );

  // Puts the dragged card under the pointer: its layout box moves when the
  // order changes, so the offset is worked out again from where it now is.
  const follow = useCallback(
    (d: Drag) => {
      const el = cards.current.get(d.id);
      if (!el) return;
      const r = el.getBoundingClientRect();
      const left = r.left - x.get();
      const top = r.top - y.get();
      x.set(pointer.current.x - d.grabX - left);
      y.set(pointer.current.y - d.grabY - top);
    },
    [x, y],
  );

  useLayoutEffect(() => {
    if (drag) follow(drag);
  }, [widgets, drag, follow]);

  useEffect(() => {
    if (!drag) return;
    const onMove = (e: PointerEvent) => {
      pointer.current = { x: e.clientX, y: e.clientY };
      follow(drag);
      if (performance.now() - lastSwap.current < SWAP_COOLDOWN_MS) return;
      for (const [id, el] of cards.current) {
        if (id === drag.id) continue;
        const r = el.getBoundingClientRect();
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) continue;
        lastSwap.current = performance.now();
        setWidgets((prev) => moveItem(prev, prev.indexOf(drag.id), prev.indexOf(id)));
        break;
      }
    };
    const onUp = () => {
      setDrag(null);
      setWidgets((prev) => {
        patchSettings({ homeWidgets: prev });
        return prev;
      });
      void animate(x, 0, SPRING);
      void animate(y, 0, SPRING);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [drag, follow, x, y]);

  const pickUp = (id: WidgetId, e: React.PointerEvent) => {
    const el = cards.current.get(id);
    if (!el || e.button !== 0) return;
    e.preventDefault();
    const r = el.getBoundingClientRect();
    pointer.current = { x: e.clientX, y: e.clientY };
    x.set(0);
    y.set(0);
    setDrag({ id, grabX: e.clientX - r.left, grabY: e.clientY - r.top });
  };

  const moveBy = (id: WidgetId, by: -1 | 1) => {
    const from = widgets.indexOf(id);
    const next = moveItem(widgets, from, from + by);
    if (next === widgets) return;
    setWidgets(next);
    patchSettings({ homeWidgets: next });
  };

  const resize = (id: WidgetId, size: WidgetSize, save: boolean) => {
    setSizes((prev) => {
      const cur = sizeOf(prev, id);
      const next = cur.w === size.w && cur.h === size.h ? prev : { ...prev, [id]: size };
      if (save) patchSettings({ homeWidgetSizes: next });
      return next;
    });
  };

  if (widgets.length === 0) return null;
  // Cards that fill the row go in a grid that packs a small card into the gap
  // a tall one leaves. One or two narrow cards stay a centred row instead: in
  // the grid they would sit at its left edge.
  const packed = widgets.reduce((n, id) => n + sizeOf(sizes, id).w, 0) >= WIDGET_COLUMNS;
  return (
    <div
      ref={rowRef}
      className={`mt-6 mx-auto w-2xl max-w-[calc(100%-2rem)] gap-2 [@media(max-height:680px)]:mt-3 ${
        packed
          ? "grid grid-flow-row-dense grid-cols-3 auto-rows-[11rem] max-sm:grid-cols-1 max-sm:auto-rows-auto"
          : "flex flex-wrap items-start justify-center"
      }`}
    >
      {widgets.map((id) => {
        const size = sizeOf(sizes, id);
        const dragging = drag?.id === id;
        return (
          <motion.div
            key={id}
            ref={(el: HTMLDivElement | null) => {
              if (el) cards.current.set(id, el);
              else cards.current.delete(id);
            }}
            // The dragged card follows the pointer instead; a layout animation
            // on it as well would pull it back to its slot.
            layout={!dragging}
            transition={SPRING}
            style={{
              ...(packed
                ? { gridColumn: `span ${size.w}`, gridRow: `span ${size.h}` }
                : { width: widthOf(size.w), height: heightOf(size.h) }),
              ...(dragging ? { x, y, zIndex: 20 } : {}),
            }}
            className={`group relative max-sm:w-full! max-sm:[grid-column:auto]! max-sm:[grid-row:auto]! ${
              id === "clock" && size.h === 1 ? "max-sm:h-28!" : size.h === 2 ? "max-sm:h-[22.5rem]!" : "max-sm:h-44!"
            } ${
              dragging ? "cursor-grabbing shadow-2xl" : ""
            }`}
          >
            {id === "clock" ? <Clock big={size.w > 1 || size.h > 1} /> : id === "todo" ? <Todos /> : <Notes />}
            <button
              type="button"
              aria-label={`Move ${labelOf(id)} (arrow keys)`}
              title="Drag to move"
              onPointerDown={(e) => pickUp(id, e)}
              onKeyDown={(e) => {
                if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
                  e.preventDefault();
                  moveBy(id, -1);
                } else if (e.key === "ArrowRight" || e.key === "ArrowDown") {
                  e.preventDefault();
                  moveBy(id, 1);
                }
              }}
              className={`${HANDLE} top-1.5 right-1.5 ${dragging ? "cursor-grabbing opacity-100" : "cursor-grab"}`}
            >
              <GripVertical size={14} />
            </button>
            <ResizeHandle
              label={labelOf(id)}
              size={size}
              row={rowRef}
              card={() => cards.current.get(id)}
              onResize={(next, save) => resize(id, next, save)}
            />
          </motion.div>
        );
      })}
    </div>
  );
}

const labelOf = (id: WidgetId) => WIDGETS.find((w) => w.id === id)?.label ?? id;

function ResizeHandle({
  label,
  size,
  row,
  card,
  onResize,
}: {
  label: string;
  size: WidgetSize;
  row: React.RefObject<HTMLDivElement | null>;
  card: () => HTMLDivElement | undefined;
  onResize: (size: WidgetSize, save: boolean) => void;
}) {
  const start = useRef<{ x: number; y: number; size: WidgetSize; unit: { col: number; row: number; gap: number }; cols: number } | null>(null);
  const [active, setActive] = useState(false);

  const onPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    const el = card();
    const rowEl = row.current;
    if (!el || !rowEl || e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const gap = parseFloat(getComputedStyle(rowEl).columnGap) || 8;
    const cols = window.matchMedia("(min-width: 640px)").matches ? WIDGET_COLUMNS : 1;
    const r = el.getBoundingClientRect();
    start.current = {
      x: e.clientX,
      y: e.clientY,
      size,
      cols,
      unit: {
        col: (rowEl.clientWidth - (WIDGET_COLUMNS - 1) * gap) / WIDGET_COLUMNS,
        row: (r.height - (size.h - 1) * gap) / size.h,
        gap,
      },
    };
    setActive(true);
  };
  const snapped = (e: React.PointerEvent) => {
    const s = start.current!;
    return snapSize(s.size, e.clientX - s.x, e.clientY - s.y, s.unit, s.cols);
  };

  return (
    <button
      type="button"
      aria-label={`Resize ${label} (arrow keys)`}
      title="Drag to resize"
      onPointerDown={onPointerDown}
      onPointerMove={(e) => start.current && onResize(snapped(e), false)}
      onPointerUp={(e) => {
        if (!start.current) return;
        onResize(snapped(e), true);
        start.current = null;
        setActive(false);
      }}
      onPointerCancel={() => {
        if (start.current) onResize(start.current.size, true);
        start.current = null;
        setActive(false);
      }}
      onKeyDown={(e) => {
        const step: Record<string, [number, number]> = {
          ArrowLeft: [-1, 0],
          ArrowRight: [1, 0],
          ArrowUp: [0, -1],
          ArrowDown: [0, 1],
        };
        const d = step[e.key];
        if (!d) return;
        e.preventDefault();
        const w = Math.min(WIDGET_COLUMNS, Math.max(1, size.w + d[0])) as WidgetSize["w"];
        const h = Math.min(2, Math.max(1, size.h + d[1])) as WidgetSize["h"];
        onResize({ w, h }, true);
      }}
      // Just outside the corner, so it never covers a control drawn in the
      // card's own corner (the to-do list's add button sits there).
      className={`${HANDLE} -right-2 -bottom-2 cursor-nwse-resize rounded-full border border-(--border-4) bg-(--bg-2) ${active ? "opacity-100" : ""}`}
    >
      <MoveDiagonal2 size={12} />
    </button>
  );
}

function sameList(a: string[], b: string[]) {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

const timeOf = (d: Date) => d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const dateOf = (d: Date) => d.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" });

// Its own leaf, so the tick re-renders the clock and nothing else, and stops
// while the tab is hidden. The text only changes once a minute; setting the
// same string again renders nothing.
function Clock({ big }: { big: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [time, setTime] = useState(() => timeOf(new Date()));
  const [date, setDate] = useState(() => dateOf(new Date()));
  useVisiblePoll(
    () => {
      const now = new Date();
      setTime(timeOf(now));
      setDate(dateOf(now));
    },
    5_000,
    ref,
  );
  return (
    <div ref={ref} className={`${CARD} items-center justify-center text-center`}>
      <p className={`${big ? "text-6xl" : "text-4xl"} font-semibold tracking-tight text-(--bright-text) tabular-nums`}>
        {time}
      </p>
      <p className="mt-1 text-xs text-(--text-muted)">{date}</p>
    </div>
  );
}

const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

function Todos() {
  const [todos, setTodos] = useState<Todo[]>(() => readSettings().homeTodos);
  const [draft, setDraft] = useState("");
  // Another tab of the shell can change the list too.
  useEffect(() => onSettingsChange((s) => setTodos((prev) => (prev === s.homeTodos ? prev : s.homeTodos))), []);

  const save = (next: Todo[]) => {
    setTodos(next);
    patchSettings({ homeTodos: next });
  };
  const left = todos.filter((t) => !t.done).length;

  return (
    <div className={CARD}>
      <p className={TITLE}>
        To-do{todos.length > 0 && ` · ${left} left`}
      </p>
      <ul className="-mx-1 flex-1 overflow-y-auto">
        {todos.length === 0 && <li className="px-1 py-1 text-xs text-(--text-muted)">Nothing yet.</li>}
        {todos.map((t) => (
          <li key={t.id} className="group flex items-center gap-2 rounded-md px-1 py-0.5 hover:bg-(--bg-3)">
            <button
              type="button"
              role="checkbox"
              aria-checked={t.done}
              aria-label={t.text}
              title={t.done ? "Mark as not done" : "Mark as done"}
              onClick={() => save(todos.map((x) => (x.id === t.id ? { ...x, done: !x.done } : x)))}
              className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border transition-colors ${
                t.done ? "border-transparent bg-(--accent) text-black" : "border-(--border-2) hover:border-(--accent)"
              }`}
            >
              {t.done && <Check size={12} strokeWidth={3} />}
            </button>
            <span className={`min-w-0 flex-1 truncate text-xs ${t.done ? "text-(--text-muted) line-through" : "text-(--text)"}`}>
              {t.text}
            </span>
            <button
              type="button"
              onClick={() => save(todos.filter((x) => x.id !== t.id))}
              aria-label={`Remove ${t.text}`}
              title="Remove"
              className="flex h-5 w-5 shrink-0 items-center justify-center rounded text-(--text-muted) opacity-0 transition-colors hover:text-rose-400 group-hover:opacity-100 touch:opacity-100"
            >
              <X size={12} />
            </button>
          </li>
        ))}
      </ul>
      <form
        className="mt-2 flex items-center gap-1"
        onSubmit={(e) => {
          e.preventDefault();
          const next = addTodo(todos, draft, newId());
          if (next !== todos) save(next);
          setDraft("");
        }}
      >
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          maxLength={MAX_TODO_LENGTH}
          placeholder="Add a task"
          aria-label="Add a task"
          className="h-7 min-w-0 flex-1 rounded-md bg-(--bg-3) px-2 text-xs text-(--bright-text) outline-none placeholder:text-(--text-muted)"
        />
        <button
          type="submit"
          aria-label="Add task"
          title="Add task"
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-(--text-muted) transition-colors hover:bg-(--bg-3) hover:text-(--bright-text)"
        >
          <Plus size={14} />
        </button>
      </form>
    </div>
  );
}

// Saved a moment after typing stops and when the field loses focus: a write
// per keystroke would rewrite the whole settings blob each time.
function Notes() {
  const [note, setNote] = useState(() => readSettings().homeNote);
  const timer = useRef<number | undefined>(undefined);
  const pending = useRef<string | null>(null);
  const flush = () => {
    window.clearTimeout(timer.current);
    if (pending.current !== null) patchSettings({ homeNote: pending.current });
    pending.current = null;
  };
  useEffect(() => flush, []);

  return (
    <div className={CARD}>
      <p className={TITLE}>Notes</p>
      <textarea
        value={note}
        maxLength={MAX_NOTE_LENGTH}
        onChange={(e) => {
          setNote(e.target.value);
          pending.current = e.target.value;
          window.clearTimeout(timer.current);
          timer.current = window.setTimeout(flush, 600);
        }}
        onBlur={flush}
        placeholder="Write something down…"
        aria-label="Notes"
        className="min-h-0 flex-1 resize-none bg-transparent text-xs leading-relaxed text-(--text) outline-none placeholder:text-(--text-muted)"
      />
    </div>
  );
}
