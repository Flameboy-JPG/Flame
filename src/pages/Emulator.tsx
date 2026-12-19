import { useEffect, useRef, useState } from "react";
import { useSearchParams, useNavigate } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import { pullCloudSave, pushCloudSave } from "../lib/cloudSave";
import { getRomBlob } from "../lib/romStorage";
import { mediaUrl } from "../lib/assetUrl";
import { getSessionToken } from "../lib/session";

const EJS_DATA_URL = "https://cdn.emulatorjs.org/stable/data/";

interface Rom {
  id: string;
  name: string;
  system: string;
  filename: string;
  gameUrl: string;
}

// Shape of the instance loader.js assigns to window.EJS_emulator. Only the
// members we touch during teardown — everything is optional because it depends
// on how far along the boot got when we unmount.
interface EJSEmulator {
  pause?: () => void;
  callEvent?: (event: string) => void;
  gameManager?: { toggleMainLoop?: (playing: number) => void };
  elements?: { parent?: { remove?: () => void } };
  Module?: { pauseMainLoop?: () => void };
}

declare global {
  interface Window {
    EJS_player?: string;
    EJS_core?: string;
    EJS_gameUrl?: string;
    EJS_pathtodata?: string;
    EJS_gameName?: string;
    EJS_threads?: boolean;
    EJS_browserMode?: "desktop" | "mobile";
    EJS_startOnLoaded?: boolean;
    EJS_emulator?: EJSEmulator;
  }
}

const isTouchDevice = () => window.matchMedia("(pointer: coarse)").matches;

// Removing the <script> tag does nothing to a booted emulator — the core keeps
// running its main loop and its audio context stays alive. Stop the loop, let
// EmulatorJS flush saves via its "exit" event, then drop its DOM.
function destroyEmulator() {
  const emu = window.EJS_emulator;
  if (!emu) return;
  try {
    emu.gameManager?.toggleMainLoop?.(0);
    emu.Module?.pauseMainLoop?.();
    emu.pause?.();
    emu.callEvent?.("exit");
    emu.elements?.parent?.remove?.();
  } catch {
    // Best-effort: a half-initialised emulator can throw here, and there is
    // nothing useful to do about it while we're already tearing down.
  }
  delete window.EJS_emulator;
}

export default function Emulator() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();

  const idbId    = searchParams.get("idb") ?? "";
  const serverId = searchParams.get("id") ?? "";
  const isArcade = searchParams.get("arcade") === "1";
  const paramSystem = searchParams.get("system") ?? "nes";
  const paramName   = searchParams.get("name") ?? "";

  const [rom, setRom] = useState<Rom | null>(null);
  const [error, setError] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const scriptLoaded = useRef(false);
  const blobUrl = useRef<string | null>(null);

  // Load ROM metadata + resolve a URL to hand to EmulatorJS
  useEffect(() => {
    let cancelled = false;

    async function load() {
      // --- IndexedDB ROM (user's local library) ---
      if (idbId) {
        const blob = await getRomBlob(idbId);
        if (!blob) { setError("ROM not found in local library."); return; }
        const url = URL.createObjectURL(blob);
        blobUrl.current = url;
        if (!cancelled) setRom({ id: idbId, name: paramName || idbId, system: paramSystem, filename: "", gameUrl: url });
        return;
      }

      // --- Arcade (curated homebrew, streamed via the server) ---
      // Name and system come from the card that linked here, so there's no
      // metadata round trip — just point EmulatorJS at the ROM endpoint.
      if (isArcade && serverId) {
        const token = getSessionToken() ?? "";
        // mediaUrl(): EmulatorJS fetches this itself, outside the fetch shim's
        // reach, so a CDN build needs the API host spelled out.
        const url = mediaUrl(`/api/emulator/arcade/rom/${encodeURIComponent(serverId)}?token=${encodeURIComponent(token)}`);
        if (!cancelled)
          setRom({
            id: serverId,
            name: paramName || serverId,
            system: paramSystem,
            filename: "",
            gameUrl: url,
          });
        return;
      }

      // --- Legacy server-stored ROM ---
      if (serverId) {
        const token = getSessionToken();
        const res = await fetch(`/api/emulator/roms/${serverId}`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        }).catch(() => null);
        if (!res?.ok) { setError("Couldn't load that ROM"); return; }
        const data: { id: string; name: string; system: string; filename: string } = await res.json();
        const url = mediaUrl(`/api/emulator/roms/${data.id}/file?token=${encodeURIComponent(token ?? "")}`);
        if (!cancelled) setRom({ ...data, gameUrl: url });
        return;
      }

      setError("No ROM selected");
    }

    load();
    return () => { cancelled = true; };
  }, [idbId, serverId, isArcade, paramSystem, paramName]);

  useEffect(() => {
    pullCloudSave();
    return () => {
      // Order matters: EmulatorJS flushes its save files to IndexedDB while
      // handling "exit", so it has to finish before we push saves to the cloud.
      destroyEmulator();
      pushCloudSave();
      if (blobUrl.current) {
        URL.revokeObjectURL(blobUrl.current);
        blobUrl.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!rom || scriptLoaded.current) return;
    scriptLoaded.current = true;

    window.EJS_player     = "#emu-root";
    window.EJS_core       = rom.system;
    window.EJS_gameUrl    = rom.gameUrl;
    window.EJS_pathtodata = EJS_DATA_URL;
    window.EJS_gameName   = rom.name;
    // EmulatorJS auto-detects mobile and shows the touch overlay; force the
    // desktop UI unless this is genuinely a touch device.
    window.EJS_browserMode = isTouchDevice() ? "mobile" : "desktop";
    window.EJS_startOnLoaded = true;
    // Threads need SharedArrayBuffer, which needs the page to be
    // cross-origin-isolated. COEP is off (see the onSend hook in
    // server/index.ts), so this is false today and the cores run
    // single-threaded — noticeable on n64/psx/nds only.
    // Left as a capability check rather than a hardcoded false, so restoring
    // isolation would light threads back up on its own.
    window.EJS_threads = typeof SharedArrayBuffer !== "undefined";

    const script = document.createElement("script");
    script.src = `${EJS_DATA_URL}loader.js`;
    document.body.appendChild(script);

    return () => {
      script.remove();
      scriptLoaded.current = false;
    };
  }, [rom]);

  return (
    // h-full, not h-screen: this page also renders inside a Cherri tab, whose
    // content box is shorter than the viewport (and narrower than it when the
    // tab is split). Sizing to the parent fills the tab exactly and still fills
    // the screen standalone, where #root is 100vh.
    <div className="h-full w-full bg-black relative overflow-hidden">
      {/* Floating overlay — kept out of the layout flow so the emulator gets the
          full frame. Fades out until hovered so it doesn't sit on the game. */}
      <header className="absolute top-0 left-0 z-20 flex items-center gap-3 px-4 h-14 opacity-30 hover:opacity-100 transition-opacity">
        <button
          onClick={() => navigate("/g")}
          className={
            __FERN__
              ? "flex h-8 items-center gap-1.5 rounded-pill bg-black/60 pl-2 pr-3 text-[13px] font-medium text-white transition-[background-color,scale] hover:bg-black/80 active:scale-95"
              : "w-8 h-8 rounded-lg flex items-center justify-center bg-black/60 text-white hover:bg-black/80 transition-colors"
          }
        >
          <ArrowLeft size={16} />
          {__FERN__ && "Back"}
        </button>
        <span className="text-sm font-medium text-white truncate drop-shadow">
          {rom?.name ?? "Emulator"}
        </span>
      </header>

      {error && (
        <div className="absolute inset-0 flex items-center justify-center text-(--text-muted) text-sm z-10">
          {error}
        </div>
      )}

      {/* EmulatorJS positions its own chrome against a parent it assumes is a
          plain width/height:100% box — don't absolutely position this one. */}
      <div
        id="emu-root"
        ref={containerRef}
        style={{ width: "100%", height: "100%", maxWidth: "100%" }}
      />
    </div>
  );
}
