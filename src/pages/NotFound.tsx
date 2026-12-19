import { useNavigate } from "react-router-dom";
import { Home, ArrowLeft } from "lucide-react";
import { useSafeBack } from "../hooks/useSafeBack";
import { navigateShell } from "../lib/shellNavigate";

export default function NotFound() {
  const navigate = useNavigate();
  const goBack = useSafeBack("/h");

  const goHome = () => {
    navigateShell("cherri://home", () => navigate("/h"));
  };

  return (
    <div className="min-h-screen bg-(--bg) text-(--bright-text) flex items-center justify-center px-6">
      <div className="text-center">
        <h1 className="text-7xl sm:text-8xl font-bold tracking-tighter text-transparent bg-clip-text bg-gradient-to-b from-(--bright-text) to-(--text-muted) mb-3">
          404
        </h1>
        <p className="text-sm text-(--text)">Page not found.</p>

        <div className="mt-8 flex items-center justify-center gap-2">
          <button
            onClick={goBack}
            className="h-9 px-3 rounded-xl bg-(--bg-1) border border-(--border-4) text-xs font-medium text-(--text) hover:text-(--bright-text) hover:bg-(--bg-2) transition-colors flex items-center gap-1.5"
          >
            <ArrowLeft size={12} />
            Back
          </button>
          <button
            onClick={goHome}
            className="h-9 px-4 rounded-xl bg-(--bright-text) text-black text-xs font-semibold hover:bg-white/90 transition-colors flex items-center gap-1.5"
          >
            <Home size={12} />
            Home
          </button>
        </div>
      </div>
    </div>
  );
}
