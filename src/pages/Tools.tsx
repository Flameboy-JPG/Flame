import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { motion, AnimatePresence } from "motion/react";
import {
  Lock,
  FileText,
  Hash,
  Binary,
  Copy,
  Check,
  RefreshCw,
  Link2,
  Code2,
  Sparkles,
  Palette,
  X,
} from "lucide-react";
import { rgbToHsl } from "../lib/color";
import ElasticSlider from "../components/ElasticSlider";
import {
  BTN_ICON,
  BTN_PRIMARY,
  BTN_SECONDARY,
  CARD,
  ERROR_BANNER,
  FIELD_LABEL,
  INPUT,
  MODAL_BACKDROP,
  MODAL_PANEL,
  TEXTAREA,
  btnDense,
} from "../lib/ui";

// The look arranges the list of tools differently. The bare global, so each
// build drops the other arrangement.
const ToolsLayout = __FERN__ ? lazy(() => import("../v2/ToolsLayout")) : null;

// What the tools are built from, so the eight of them cannot drift apart.
const MONO_INPUT = `${INPUT} min-w-0 flex-1 font-mono`;
const MONO_AREA = `${TEXTAREA} font-mono`;
const ACTION = `${BTN_PRIMARY} flex w-full items-center justify-center gap-1.5`;
// A row holding one line and its Copy button.
const RESULT_ROW = __FERN__
  ? "flex items-center gap-2 rounded-pill bg-(--bg-2) py-1.5 pl-4 pr-1.5"
  : "flex items-center gap-2 p-2.5 rounded-xl bg-(--bg-2) border border-(--border-4)";
const RANGE = "w-full h-1.5 rounded-xl bg-(--bg-3) accent-(--accent)";

const FILTERS = [
  ["all", "All"],
  ["generator", "Generators"],
  ["encoder", "Encoders"],
  ["converter", "Converters"],
  ["utility", "Utilities"],
] as const;

const MODES = [
  { id: "encode", label: "Encode" },
  { id: "decode", label: "Decode" },
] as const;
type Mode = (typeof MODES)[number]["id"];

// Encode or decode. `id` keeps the two tools' highlights apart.
function ModeSwitch({ id, mode, onChange }: { id: string; mode: Mode; onChange: (m: Mode) => void }) {
  if (__FERN__) return <ElasticSlider options={MODES} value={mode} onChange={onChange} label="Mode" />;
  return (
    <div className="flex items-center gap-1 p-0.5 rounded-xl bg-(--bg-1) border border-(--border-4)">
      {MODES.map((m) => (
        <button
          key={m.id}
          type="button"
          onClick={() => onChange(m.id)}
          className={`relative flex-1 h-7 rounded-xl text-xs font-medium transition-colors ${
            mode === m.id ? "text-(--bright-text)" : "text-(--text-muted)"
          }`}
        >
          {mode === m.id && (
            <motion.div
              layoutId={`${id}-mode-bg`}
              className="absolute inset-0 rounded-xl bg-(--bg-3)"
              transition={{ type: "spring", duration: 0.25, bounce: 0.15 }}
            />
          )}
          <span className="relative">{m.label}</span>
        </button>
      ))}
    </div>
  );
}

type ToolId =
  | "password"
  | "base64"
  | "hash"
  | "uuid"
  | "json"
  | "url"
  | "color"
  | "lorem";

interface Tool {
  id: ToolId;
  name: string;
  description: string;
  icon: React.ReactNode;
  category: "generator" | "encoder" | "converter" | "utility";
}

const TOOLS: Tool[] = [
  {
    id: "password",
    name: "Password Generator",
    description: "Generate secure random passwords",
    icon: <Lock size={16} />,
    category: "generator",
  },
  {
    id: "base64",
    name: "Base64 Encode/Decode",
    description: "Encode or decode Base64 strings",
    icon: <Binary size={16} />,
    category: "encoder",
  },
  {
    id: "hash",
    name: "Hash Generator",
    description: "Generate MD5, SHA-1, SHA-256 hashes",
    icon: <Hash size={16} />,
    category: "encoder",
  },
  {
    id: "uuid",
    name: "UUID Generator",
    description: "Generate random UUIDs/GUIDs",
    icon: <Sparkles size={16} />,
    category: "generator",
  },
  {
    id: "json",
    name: "JSON Formatter",
    description: "Format and validate JSON",
    icon: <Code2 size={16} />,
    category: "converter",
  },
  {
    id: "url",
    name: "URL Encode/Decode",
    description: "Encode or decode URL strings",
    icon: <Link2 size={16} />,
    category: "encoder",
  },
  {
    id: "color",
    name: "Color Converter",
    description: "Convert between color formats",
    icon: <Palette size={16} />,
    category: "converter",
  },
  {
    id: "lorem",
    name: "Lorem Ipsum Generator",
    description: "Generate placeholder text",
    icon: <FileText size={16} />,
    category: "generator",
  },
];

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <button
      type="button"
      onClick={handleCopy}
      className={`${btnDense(BTN_SECONDARY)} flex shrink-0 items-center gap-1.5`}
    >
      {copied ? <Check size={14} /> : <Copy size={14} />}
      {copied ? "Copied!" : "Copy"}
    </button>
  );
}

function PasswordGenerator() {
  const [password, setPassword] = useState("");
  const [length, setLength] = useState(16);
  const [options, setOptions] = useState({
    uppercase: true,
    lowercase: true,
    numbers: true,
    symbols: true,
  });

  const generate = () => {
    let chars = "";
    if (options.uppercase) chars += "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
    if (options.lowercase) chars += "abcdefghijklmnopqrstuvwxyz";
    if (options.numbers) chars += "0123456789";
    if (options.symbols) chars += "!@#$%^&*()_+-=[]{}|;:,.<>?";

    if (!chars) chars = "abcdefghijklmnopqrstuvwxyz";

    let result = "";
    for (let i = 0; i < length; i++) {
      result += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    setPassword(result);
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <input
          type="text"
          value={password}
          readOnly
          placeholder="Press Generate"
          className={MONO_INPUT}
        />
        <CopyButton text={password} />
        <button
          type="button"
          onClick={generate}
          className={`${BTN_PRIMARY} flex shrink-0 items-center gap-1.5`}
        >
          <RefreshCw size={14} />
          Generate
        </button>
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-xs text-(--text)">Length: {length}</span>
        </div>
        <input
          type="range"
          min="4"
          max="64"
          value={length}
          onChange={(e) => setLength(Number(e.target.value))}
          className={RANGE}
        />
      </div>

      <div className="grid grid-cols-2 gap-2">
        {(
          [
            ["uppercase", "Uppercase (A-Z)"],
            ["lowercase", "Lowercase (a-z)"],
            ["numbers", "Numbers (0-9)"],
            ["symbols", "Symbols (!@#$)"],
          ] as const
        ).map(([key, label]) => (
          <label
            key={key}
            className={
              __FERN__
                ? "flex cursor-pointer items-center gap-2 rounded-pill bg-(--bg-2) px-3 py-2 transition-colors hover:bg-(--bg-3)"
                : "flex items-center gap-2 p-2 rounded-xl bg-(--bg-2) border border-(--border-4) cursor-pointer hover:bg-(--bg-3) transition-colors"
            }
          >
            <input
              type="checkbox"
              checked={options[key]}
              onChange={(e) =>
                setOptions({ ...options, [key]: e.target.checked })
              }
              className="w-3.5 h-3.5 accent-(--accent)"
            />
            <span className="text-xs text-(--text)">{label}</span>
          </label>
        ))}
      </div>
    </div>
  );
}

function Base64Tool() {
  const [input, setInput] = useState("");
  const [output, setOutput] = useState("");
  const [mode, setMode] = useState<Mode>("encode");

  const process = () => {
    try {
      if (mode === "encode") {
        setOutput(btoa(input));
      } else {
        setOutput(atob(input));
      }
    } catch {
      setOutput("Error: Invalid input");
    }
  };

  return (
    <div className="space-y-4">
      <ModeSwitch id="base64" mode={mode} onChange={setMode} />

      <textarea
        value={input}
        onChange={(e) => setInput(e.target.value)}
        placeholder={`Enter text to ${mode}...`}
        className={`${MONO_AREA} h-24`}
      />

      <button
        type="button"
        onClick={process}
        className={ACTION}
      >
        {mode === "encode" ? "Encode" : "Decode"}
      </button>

      {output && (
        <div className="relative">
          <textarea
            value={output}
            readOnly
            className={`${MONO_AREA} h-24`}
          />
          <div className="absolute top-2 right-2">
            <CopyButton text={output} />
          </div>
        </div>
      )}
    </div>
  );
}

function HashGenerator() {
  const [input, setInput] = useState("");
  const [hashes, setHashes] = useState<Record<string, string>>({});

  const generate = async () => {
    const encoder = new TextEncoder();
    const data = encoder.encode(input);

    const results: Record<string, string> = {};

    for (const algo of ["SHA-1", "SHA-256", "SHA-384", "SHA-512"]) {
      const hashBuffer = await crypto.subtle.digest(algo, data);
      const hashArray = Array.from(new Uint8Array(hashBuffer));
      results[algo] = hashArray
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
    }

    setHashes(results);
  };

  return (
    <div className="space-y-4">
      <textarea
        value={input}
        onChange={(e) => setInput(e.target.value)}
        placeholder="Enter text to hash..."
        className={`${TEXTAREA} h-24`}
      />

      <button
        type="button"
        onClick={generate}
        className={ACTION}
      >
        Generate Hashes
      </button>

      {Object.keys(hashes).length > 0 && (
        <div className="space-y-2">
          {Object.entries(hashes).map(([algo, hash]) => (
            <div
              key={algo}
              className={CARD}
            >
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-xs font-medium text-(--text)">
                  {algo}
                </span>
                <CopyButton text={hash} />
              </div>
              <p className="text-xs text-(--bright-text) font-mono break-all">
                {hash}
              </p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function UUIDGenerator() {
  const [uuids, setUuids] = useState<string[]>([]);
  const [count, setCount] = useState(1);

  const generate = () => {
    const newUuids = Array.from({ length: count }, () => crypto.randomUUID());
    setUuids(newUuids);
  };

  return (
    <div className="space-y-4">
      <div className="flex items-end gap-2">
        <label className="min-w-0 flex-1">
          <span className={FIELD_LABEL}>Number of UUIDs</span>
          <input
            type="number"
            min="1"
            max="20"
            value={count}
            onChange={(e) => setCount(Number(e.target.value))}
            className={INPUT}
          />
        </label>
        <button
          type="button"
          onClick={generate}
          className={`${BTN_PRIMARY} flex shrink-0 items-center gap-1.5`}
        >
          <RefreshCw size={14} />
          Generate
        </button>
      </div>

      {uuids.length > 0 && (
        <div className="space-y-2">
          {uuids.map((uuid, i) => (
            <div
              key={i}
              className={RESULT_ROW}
            >
              <span className="min-w-0 flex-1 truncate font-mono text-xs text-(--bright-text)">
                {uuid}
              </span>
              <CopyButton text={uuid} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function JSONFormatter() {
  const [input, setInput] = useState("");
  const [output, setOutput] = useState("");
  const [error, setError] = useState("");

  const format = () => {
    try {
      const parsed = JSON.parse(input);
      setOutput(JSON.stringify(parsed, null, 2));
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Invalid JSON");
      setOutput("");
    }
  };

  const minify = () => {
    try {
      const parsed = JSON.parse(input);
      setOutput(JSON.stringify(parsed));
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Invalid JSON");
      setOutput("");
    }
  };

  return (
    <div className="space-y-4">
      <textarea
        value={input}
        onChange={(e) => setInput(e.target.value)}
        placeholder='{"key": "value"}'
        className={`${MONO_AREA} h-32`}
      />

      <div className="flex gap-2">
        <button
          type="button"
          onClick={format}
          className={`${BTN_PRIMARY} flex-1`}
        >
          Format
        </button>
        <button type="button" onClick={minify} className={`${BTN_SECONDARY} flex-1`}>
          Minify
        </button>
      </div>

      {error && (
        <div role="alert" className={ERROR_BANNER}>
          {error}
        </div>
      )}

      {output && (
        <div className="relative">
          <textarea
            value={output}
            readOnly
            className={`${MONO_AREA} h-32`}
          />
          <div className="absolute top-2 right-2">
            <CopyButton text={output} />
          </div>
        </div>
      )}
    </div>
  );
}

function URLTool() {
  const [input, setInput] = useState("");
  const [output, setOutput] = useState("");
  const [mode, setMode] = useState<Mode>("encode");

  const process = () => {
    try {
      if (mode === "encode") {
        setOutput(encodeURIComponent(input));
      } else {
        setOutput(decodeURIComponent(input));
      }
    } catch {
      setOutput("Error: Invalid input");
    }
  };

  return (
    <div className="space-y-4">
      <ModeSwitch id="url" mode={mode} onChange={setMode} />

      <textarea
        value={input}
        onChange={(e) => setInput(e.target.value)}
        placeholder={`Enter URL to ${mode}...`}
        className={`${MONO_AREA} h-24`}
      />

      <button
        type="button"
        onClick={process}
        className={ACTION}
      >
        {mode === "encode" ? "Encode" : "Decode"}
      </button>

      {output && (
        <div className="relative">
          <textarea
            value={output}
            readOnly
            className={`${MONO_AREA} h-24`}
          />
          <div className="absolute top-2 right-2">
            <CopyButton text={output} />
          </div>
        </div>
      )}
    </div>
  );
}

function ColorConverter() {
  const [hex, setHex] = useState("#3b82f6");
  const [rgb, setRgb] = useState("59, 130, 246");
  const [hsl, setHsl] = useState("217, 91%, 60%");

  const hexToRgb = (h: string) => {
    const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(h);
    return result
      ? `${parseInt(result[1], 16)}, ${parseInt(result[2], 16)}, ${parseInt(result[3], 16)}`
      : "";
  };

  const hexToHsl = (hex: string) => {
    const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
    if (!result) return "";

    const [h, s, l] = rgbToHsl(
      parseInt(result[1], 16),
      parseInt(result[2], 16),
      parseInt(result[3], 16),
    );

    return `${Math.round((h / 6) * 360)}, ${Math.round(s * 100)}%, ${Math.round(l * 100)}%`;
  };

  const updateFromHex = (value: string) => {
    setHex(value);
    setRgb(hexToRgb(value));
    setHsl(hexToHsl(value));
  };

  return (
    <div className="space-y-4">
      <div
        className="h-32 rounded-xl border border-(--border-4)"
        style={{ backgroundColor: hex }}
      />

      <div className="space-y-2">
        <div>
          <label className={FIELD_LABEL}>HEX</label>
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={hex}
              onChange={(e) => updateFromHex(e.target.value)}
              className={MONO_INPUT}
            />
            <input
              type="color"
              value={hex}
              onChange={(e) => updateFromHex(e.target.value)}
              aria-label="Pick a color"
              className="h-9 w-9 shrink-0 cursor-pointer rounded-xl border border-(--border-4)"
            />
          </div>
        </div>

        <div>
          <label className={FIELD_LABEL}>RGB</label>
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={rgb}
              readOnly
              className={MONO_INPUT}
            />
            <CopyButton text={`rgb(${rgb})`} />
          </div>
        </div>

        <div>
          <label className={FIELD_LABEL}>HSL</label>
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={hsl}
              readOnly
              className={MONO_INPUT}
            />
            <CopyButton text={`hsl(${hsl})`} />
          </div>
        </div>
      </div>
    </div>
  );
}

function LoremGenerator() {
  const [output, setOutput] = useState("");
  const [paragraphs, setParagraphs] = useState(3);

  const lorem = [
    "Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua.",
    "Ut enim ad minim veniam, quis nostrud exercitation ullamco laboris nisi ut aliquip ex ea commodo consequat.",
    "Duis aute irure dolor in reprehenderit in voluptate velit esse cillum dolore eu fugiat nulla pariatur.",
    "Excepteur sint occaecat cupidatat non proident, sunt in culpa qui officia deserunt mollit anim id est laborum.",
    "Sed ut perspiciatis unde omnis iste natus error sit voluptatem accusantium doloremque laudantium.",
  ];

  const generate = () => {
    const text = Array.from({ length: paragraphs }, () => lorem.join(" ")).join(
      "\n\n",
    );
    setOutput(text);
  };

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-xs text-(--text)">
            Paragraphs: {paragraphs}
          </span>
        </div>
        <input
          type="range"
          min="1"
          max="10"
          value={paragraphs}
          onChange={(e) => setParagraphs(Number(e.target.value))}
          className={RANGE}
        />
      </div>

      <button
        type="button"
        onClick={generate}
        className={ACTION}
      >
        <RefreshCw size={14} />
        Generate Lorem Ipsum
      </button>

      {output && (
        <div className="relative">
          <textarea
            value={output}
            readOnly
            className={`${TEXTAREA} h-48`}
          />
          <div className="absolute top-2 right-2">
            <CopyButton text={output} />
          </div>
        </div>
      )}
    </div>
  );
}

export default function Tools() {
  const [selectedTool, setSelectedTool] = useState<ToolId | null>(null);
  const [filter, setFilter] = useState<"all" | Tool["category"]>("all");

  const filteredTools =
    filter === "all" ? TOOLS : TOOLS.filter((t) => t.category === filter);

  const selectedToolData = TOOLS.find((t) => t.id === selectedTool);

  const modalRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!selectedTool) return;
    const onKey = (e: KeyboardEvent) => {
      // No client rects means this tab is display:none behind another one,
      // and Escape belongs to whatever is on screen.
      if (e.key === "Escape" && modalRef.current?.getClientRects().length) {
        setSelectedTool(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedTool]);

  // The dialog is beside the list, not in it: the look's list animates in
  // with a transform, which would re-anchor a fixed modal to itself.
  const dialog = (
    <AnimatePresence>
      {selectedTool && selectedToolData && (
        <motion.div
          ref={modalRef}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.15 }}
          className={MODAL_BACKDROP}
          onClick={() => setSelectedTool(null)}
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.96 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.96 }}
            transition={{ duration: 0.2 }}
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-label={selectedToolData.name}
            className={`${MODAL_PANEL.replace("max-w-md", "max-w-2xl")} max-h-[90dvh] overflow-y-auto p-6`}
          >
            <div className="mb-6 flex items-start justify-between gap-3">
              <div className="flex min-w-0 items-center gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-(--bg-3) text-(--accent)">
                  {selectedToolData.icon}
                </div>
                <div className="min-w-0">
                  <h2 className="text-base font-semibold text-(--bright-text)">
                    {selectedToolData.name}
                  </h2>
                  <p className="text-xs text-(--text-muted)">
                    {selectedToolData.description}
                  </p>
                </div>
              </div>
              <button
                onClick={() => setSelectedTool(null)}
                aria-label="Close"
                title="Close"
                type="button"
                className={`${BTN_ICON} shrink-0`}
              >
                <X size={16} />
              </button>
            </div>

            <div>
              {selectedTool === "password" && <PasswordGenerator />}
              {selectedTool === "base64" && <Base64Tool />}
              {selectedTool === "hash" && <HashGenerator />}
              {selectedTool === "uuid" && <UUIDGenerator />}
              {selectedTool === "json" && <JSONFormatter />}
              {selectedTool === "url" && <URLTool />}
              {selectedTool === "color" && <ColorConverter />}
              {selectedTool === "lorem" && <LoremGenerator />}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );

  // One conditional on the bare global: each build folds it and is left with
  // its own arrangement only.
  return __FERN__ ? (
    <>
      {/* Its own boundary, so the page does not suspend as a whole. */}
      <Suspense fallback={null}>
        {ToolsLayout && (
          <ToolsLayout
            // A chip for a category with nothing in it leads to an empty page.
            filters={FILTERS.map(([id, label]) => ({
              id,
              label,
              count: id === "all" ? TOOLS.length : TOOLS.filter((t) => t.category === id).length,
            })).filter((f) => f.count > 0)}
            filter={filter}
            // lazy() drops the layout's type parameters, so the ids come back as
            // plain strings; they are the ones handed in two props up.
            onFilter={(id) => setFilter(id as (typeof FILTERS)[number][0])}
            tools={filteredTools}
            onOpen={(id) => setSelectedTool(id as ToolId)}
          />
        )}
      </Suspense>
      {dialog}
    </>
  ) : (
    <div className="min-h-screen bg-(--bg) text-(--bright-text)">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 pt-8 pb-16">
        <div className="mb-8">
          <h1 className="text-3xl font-bold tracking-tight mb-2">Tools</h1>
          <p className="text-sm text-(--text)">
            Handy utilities for developers and creators
          </p>
        </div>

        <div className="flex items-center gap-1 mb-6 overflow-x-auto scrollbar-none p-0.5 rounded-xl bg-(--bg-1) border border-(--border-4)">
          {FILTERS.map(([id, label]) => (
            <button
              key={id}
              onClick={() => setFilter(id)}
              className={`relative h-7 px-3 rounded-xl text-xs font-medium transition-colors shrink-0 ${
                filter === id ? "text-(--bright-text)" : "text-(--text-muted)"
              }`}
            >
              {filter === id && (
                <motion.div
                  layoutId="tools-filter-bg"
                  className="absolute inset-0 rounded-xl bg-(--bg-3)"
                  transition={{ type: "spring", duration: 0.25, bounce: 0.15 }}
                />
              )}
              <span className="relative">{label}</span>
            </button>
          ))}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
          {filteredTools.map((tool) => (
            <motion.button
              key={tool.id}
              whileHover={{ scale: 1.02, y: -2 }}
              whileTap={{ scale: 0.98 }}
              onClick={() => setSelectedTool(tool.id)}
              className="group p-4 rounded-xl bg-(--bg-1) border border-(--border-4) hover:border-(--border-2) hover:bg-(--bg-2) transition-all text-left"
            >
              <div className="w-9 h-9 rounded-xl bg-(--bg-3) border border-(--border-4) flex items-center justify-center text-(--text) group-hover:text-(--accent) transition-colors mb-3">
                {tool.icon}
              </div>
              <h3 className="text-sm font-semibold text-(--bright-text) mb-1">
                {tool.name}
              </h3>
              <p className="text-xs text-(--text-muted) leading-relaxed">
                {tool.description}
              </p>
            </motion.button>
          ))}
        </div>
        {dialog}
      </div>
    </div>
  );
}
