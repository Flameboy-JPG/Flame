import { Component, useEffect, useState, type ReactNode } from "react";
import { RefreshCw, Copy, Check } from "lucide-react";
import { copyText } from "../lib/clipboard";

declare global {
  interface Window {
    goBoom?: (message?: string) => void;
  }
}

// Console helper: window.goBoom("optional message") throws during the next
// render so the ErrorBoundary above catches it. Mounted once from main.tsx.
export function BoomTrigger() {
  const [boom, setBoom] = useState<string | null>(null);
  useEffect(() => {
    window.goBoom = (message = "goBoom() triggered from console") =>
      setBoom(message);
    return () => {
      delete window.goBoom;
    };
  }, []);
  if (boom !== null) throw new Error(boom);
  return null;
}

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
  copied: boolean;
}

export default class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, copied: false };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  componentDidCatch(error: Error, info: { componentStack?: string | null }) {
    console.error("[cherri] tree error:", error, info.componentStack);
  }

  reset = () => window.location.reload();

  copy = async () => {
    const { error } = this.state;
    if (!error) return;
    if (await copyText(`${error.name}: ${error.message}\n\n${error.stack ?? ""}`)) {
      this.setState({ copied: true });
      setTimeout(() => this.setState({ copied: false }), 1500);
    }
  };

  render() {
    const { error, copied } = this.state;
    if (!error) return this.props.children;

    return (
      <div className="min-h-screen w-full bg-(--bg) text-(--bright-text) flex items-center justify-center px-6">
        <div className="w-full max-w-md">
          <h1 className="text-2xl font-semibold mb-2">Uh oh...</h1>
          <p className="text-sm text-(--text) leading-relaxed mb-5">
            A part of the interface crashed. Reloading usually clears it. If it
            keeps happening, copy the details below and send them over.
          </p>

          <div className="rounded-xl bg-(--bg-1) border border-(--border-4) p-3 mb-5 font-mono text-[11px] leading-relaxed text-(--text) break-all max-h-40 overflow-auto">
            <span className="text-(--bright-text)">{error.name}:</span>{" "}
            {error.message}
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={this.reset}
              className="h-9 px-4 rounded-xl bg-(--bright-text) text-black text-xs font-semibold hover:bg-white/90 transition-colors flex items-center gap-1.5"
            >
              <RefreshCw size={12} />
              Reload
            </button>
            <button
              onClick={this.copy}
              className="h-9 px-3 rounded-xl bg-(--bg-1) border border-(--border-4) text-xs font-medium text-(--text) hover:text-(--bright-text) hover:bg-(--bg-2) transition-colors flex items-center gap-1.5"
            >
              {copied ? <Check size={12} /> : <Copy size={12} />}
              {copied ? "Copied" : "Copy details"}
            </button>
          </div>
        </div>
      </div>
    );
  }
}
